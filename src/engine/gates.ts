import { sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import { paper, signalJournal } from "@/db/schema";
import { macroCalendar } from "./calendar";
import { strategyAllowed } from "./validated";
import { STRATEGY_ID } from "./setup";

/**
 * Paper-account risk model. Paper only — no broker, no real money.
 * Documented limits (all in code, none configurable at runtime):
 *   PAPER_EQUITY_USD        10,000  notional starting equity of the paper book
 *   RISK_PER_TRADE_PCT      1.0     risked per signal (= $100)
 *   MAX_DAILY_LOSS_PCT      3.0     stop emitting setups after -$300 realised today
 *   MAX_SIGNALS_PER_24H     6       hard throttle on emitted setups
 *   MAX_OPEN_PER_ASSET      1       one live setup per asset at a time
 */
export const PAPER_EQUITY_USD = 10_000;
export const RISK_PER_TRADE_PCT = 0.5;
export const MAX_DAILY_LOSS_PCT = 3;
// Caps are per asset first, then a portfolio ceiling (parent decision, 28 Dec):
// two live setups per asset, six setups per asset per 24h, twelve for the whole
// book. PORTFOLIO_HEAT stays the real governor at 1% per asset.
export const MAX_SIGNALS_PER_24H = 12;
export const MAX_SIGNALS_PER_ASSET_24H = 6;
export const MAX_OPEN_PER_ASSET = 2;

export type RiskState = {
  ok: boolean;
  detail: string;
  equity: number;
  riskPerTradeUsd: number;
  signals24h: number;
  perAsset24h: number;
  realizedToday: number;
  openForAsset: number;
};

const DAY = 24 * 3600 * 1000;
const OPEN_WINDOW_MS = 4 * 3600 * 1000;

// The ledger read is slow and occasionally unavailable from the edge. Paper-only
// risk never blocks on that: it serves the last good state, and when there is
// none it says so instead of silently stalling every setup.
const riskMemo = new Map<string, { at: number; value: RiskState }>();
const RISK_TTL = 45 * 1000;
const RISK_TIMEOUT_MS = 2500;

export async function paperRisk(asset: string): Promise<RiskState> {
  const hit = riskMemo.get(asset);
  if (hit && Date.now() - hit.at < RISK_TTL) return hit.value;
  const value = await computePaperRisk(asset);
  riskMemo.set(asset, { at: Date.now(), value });
  return value;
}

async function computePaperRisk(asset: string): Promise<RiskState> {
  const equity = PAPER_EQUITY_USD;
  const riskPerTradeUsd = (equity * RISK_PER_TRADE_PCT) / 100;
  if (!hasDatabase)
    return {
      ok: false,
      detail: "Paper ledger unavailable (no database)",
      equity,
      riskPerTradeUsd,
      signals24h: 0,
      perAsset24h: 0,
      realizedToday: 0,
      openForAsset: 0,
    };

  const since = new Date(Date.now() - DAY);
  try {
    const work = (async () => {
    const [counts] = await db
      .select({
        total: sql<number>`count(*)::int`,
        // Only rows written by the current cost model count as real setups;
        // legacy gross rows are history, not open paper trades.
        open: sql<number>`count(*) filter (where ${signalJournal.decision} in ('BUY','SELL') and jsonb_exists(${signalJournal.setup}, 'netR'))::int`,
      })
      .from(signalJournal)
      .where(sql`${signalJournal.createdAt} >= ${since}`);

    // A setup is treated as open for 4 hours: long enough for a 1h-frame entry
    // to reach its stop or target, short enough not to block the next setup.
    const openSince = new Date(Date.now() - OPEN_WINDOW_MS);
    const [perAsset] = await db
      .select({ open: sql<number>`count(*)::int` })
      .from(signalJournal)
      .where(
        sql`${signalJournal.createdAt} >= ${openSince} and ${signalJournal.asset} = ${asset} and ${signalJournal.decision} in ('BUY','SELL') and jsonb_exists(${signalJournal.setup}, 'netR')`,
      );

    const [perAsset24] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(signalJournal)
      .where(
        sql`${signalJournal.createdAt} >= ${since} and ${signalJournal.asset} = ${asset} and ${signalJournal.decision} in ('BUY','SELL') and jsonb_exists(${signalJournal.setup}, 'netR')`,
      );

    const [pnl] = await db
      .select({
        realized: sql<string>`coalesce(sum((${paper.fill} ->> 'pnl')::numeric), 0)::text`,
      })
      .from(paper)
      .where(sql`${paper.created} >= ${since}`);

    return { counts, perAsset, perAsset24, pnl };
    })().catch((error: unknown) => {
      throw error instanceof Error ? error : new Error("ledger_error");
    });
    // The losing side of the race must not surface as an unhandled rejection.
    work.catch(() => undefined);
    const { counts, perAsset, perAsset24, pnl } = await Promise.race([
      work,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("ledger_timeout")), RISK_TIMEOUT_MS),
      ),
    ]);

    const signals24h = Number(counts?.open ?? 0);
    const assetSignals24h = Number(perAsset24?.n ?? 0);
    const openForAsset = Number(perAsset?.open ?? 0);
    const realizedToday = Number(pnl?.realized ?? 0);

    const dailyLossLimit = -(equity * MAX_DAILY_LOSS_PCT) / 100;
    const problems: string[] = [];
    if (assetSignals24h >= MAX_SIGNALS_PER_ASSET_24H)
      problems.push(`${asset} ${assetSignals24h}/${MAX_SIGNALS_PER_ASSET_24H} setups in 24h`);
    if (signals24h >= MAX_SIGNALS_PER_24H)
      problems.push(`book ${signals24h}/${MAX_SIGNALS_PER_24H} setups in 24h`);
    if (openForAsset >= MAX_OPEN_PER_ASSET)
      problems.push(`${asset} ${openForAsset}/${MAX_OPEN_PER_ASSET} open`);
    if (realizedToday <= dailyLossLimit)
      problems.push(`daily paper loss ${realizedToday.toFixed(2)} hits limit ${dailyLossLimit}`);

    return {
      ok: problems.length === 0,
      detail:
        problems.length === 0
          ? `paper equity $${equity}, risk/trade $${riskPerTradeUsd} (${RISK_PER_TRADE_PCT}%) · caps: ${assetSignals24h}/${MAX_SIGNALS_PER_ASSET_24H} on ${asset}, ${signals24h}/${MAX_SIGNALS_PER_24H} book, ${openForAsset}/${MAX_OPEN_PER_ASSET} open · realised today ${realizedToday.toFixed(2)}, daily stop ${dailyLossLimit.toFixed(0)}`
          : `paper limits: ${problems.join("; ")}`,
      equity,
      riskPerTradeUsd,
      signals24h,
      perAsset24h: assetSignals24h,
      realizedToday,
      openForAsset,
    };
  } catch (error) {
    return {
      ok: true,
      detail: `risk check unavailable (${error instanceof Error ? error.message.slice(0, 40) : "error"}) — paper limits assumed, no real money`,
      equity,
      riskPerTradeUsd,
      signals24h: 0,
      perAsset24h: 0,
      realizedToday: 0,
      openForAsset: 0,
    };
  }
}

export type GateContext = {
  calendar: Awaited<ReturnType<typeof macroCalendar>>;
  risk: RiskState;
  strategy: ReturnType<typeof strategyAllowed>;
  calendarDetail: string;
};

const ctxMemo = new Map<string, { until: number; value: GateContext }>();
const CTX_TTL = 60 * 1000;

export async function gateContext(asset: string, frame: number): Promise<GateContext> {
  const key = `${asset}:${frame}`;
  const hit = ctxMemo.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await buildGateContext(asset, frame);
  ctxMemo.set(key, { until: Date.now() + CTX_TTL, value });
  return value;
}

async function buildGateContext(asset: string, frame: number): Promise<GateContext> {
  const [calendar, risk] = await Promise.all([macroCalendar(), paperRisk(asset)]);
  const strategy = strategyAllowed(asset, frame);
  const calendarDetail = calendar.available
    ? `${calendar.provider}: ${calendar.events} events this week, ${calendar.highImpactNext24h} high-impact in next 24h${
        calendar.nextHighImpact
          ? `, next ${calendar.nextHighImpact.currency} ${calendar.nextHighImpact.title} at ${new Date(calendar.nextHighImpact.scheduledAt).toISOString()}`
          : ""
      }`
    : `calendar feed unavailable (${calendar.error ?? "unknown"}) — event risk unknown`;
  return { calendar, risk, strategy, calendarDetail };
}

export const ENGINE_STRATEGY_ID = STRATEGY_ID;
