import { and, eq, gte, ne } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import { alertEvents, alertRules, signalJournal } from "@/db/schema";
import { analyze } from "@/engine/analysis";
import type { Asset } from "@/engine/core";
import { eligibility } from "@/engine/decision";
import {
  gateContext,
  PAPER_EQUITY_USD,
  RISK_PER_TRADE_PCT,
  MAX_SIGNALS_PER_24H,
  MAX_SIGNALS_PER_ASSET_24H,
  MAX_OPEN_PER_ASSET,
} from "@/engine/gates";
import { notifyTelegram } from "@/engine/notify";
import { market } from "@/engine/providers";
import { brokerCost, BROKERS, activeBroker, referenceLevels, roundTripBps, STRATEGIES } from "@/engine/strategies-run";
import statsFile from "@/engine/stats.json";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const runtime = "nodejs";

type Target = { asset: Asset; frame: number };
const TARGETS: Target[] = [
  { asset: "BTC", frame: 60 },
  { asset: "BTC", frame: 240 },
  { asset: "BTC", frame: 1440 },
  { asset: "EUR", frame: 60 },
  { asset: "EUR", frame: 240 },
  { asset: "XAU", frame: 1440 },
  { asset: "XAU", frame: 240 },
  { asset: "XAU", frame: 60 },
  { asset: "ETH", frame: 1440 },
  { asset: "ETH", frame: 240 },
  { asset: "BNB", frame: 1440 },
];

type StatRow = {
  strategy: string;
  asset: string;
  frame: number;
  grossR: number;
  netR: number;
  trades: number;
  winRate: number;
  tStat: number;
  maxDrawdownR: number;
  oosTrades: number;
  oosNetR: number;
  period: string;
  source: string;
  certified: boolean;
};

const STATS = statsFile as StatRow[];
// The live engine is deliberately narrow: only the strategies re-measured on
// real Exness daily data (2017-2026) and certified there may emit. Everything
// else is research-only until it is re-measured on the same data (EXP-024).
const LIVE_SCOPE: { asset: string; frame: number; strategy: string }[] = [
  { asset: "XAU", frame: 1440, strategy: "TURTLE55-v1" },
  // DONCHIAN20x10-VOLREGIME-v1 on XAU left the live engine on 2026-12-28: its
  // deflated Sharpe falls to 0.7136 once the trial count is corrected to 52,
  // below the 0.80 bar. Same trades, same profit - the discount got bigger.
];
const inLiveScope = (asset: string, frame: number, strategy: string) =>
  LIVE_SCOPE.some((x) => x.asset === asset && x.frame === frame && x.strategy === strategy);

const statFor = (strategy: string, asset: string, frame: number) =>
  STATS.find((s) => s.strategy === strategy && s.asset === asset && s.frame === frame) ?? null;

// Round-trip cost as a share of the risked distance. Daily bars on gold carry a
// structurally tight stop (~3% of price) against a 58bps round trip, so the cap
// is 20% on the daily frame and 15% intraday.
const CRYPTO_CLUSTER = ["BTC", "ETH", "BNB"];
const CRYPTO_HEAT_CAP_PCT = 2;
const COST_TO_RISK_MAX_INTRADAY = 0.15;
const COST_TO_RISK_MAX_DAILY = 0.2;
const costCapFor = (frame: number) => (frame >= 1440 ? COST_TO_RISK_MAX_DAILY : COST_TO_RISK_MAX_INTRADAY);
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;

function authorised(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given =
    req.headers.get("x-cron-secret") ??
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    new URL(req.url).searchParams.get("secret");
  return given === secret;
}

export async function GET(req: Request) {
  if (!authorised(req)) return Response.json({ error: "UNAUTHORISED" }, { status: 401 });
  if (!hasDatabase) return Response.json({ error: "DATABASE_UNAVAILABLE" }, { status: 503 });

  const startedAt = new Date().toISOString();
  const url = new URL(req.url);
  const only = (url.searchParams.get("targets") ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const scope = only.length ? TARGETS.filter((t) => only.includes(`${t.asset}:${t.frame}`)) : TARGETS;
  const rows: Record<string, unknown>[] = [];
  const barsByKey = new Map<string, { time: number; open: string; high: string; low: string; close: string }[]>();

  type Pending = typeof signalJournal.$inferInsert;
  const pending: Pending[] = [];
  const results: Record<string, unknown>[] = [];

  // ---- gather market data + build rows (no DB round-trips in the hot loop) ----
  const perTarget = await Promise.all(
    scope.map(async (target) => {
      const { asset, frame } = target;
      const costs = brokerCost(asset);
      const t0 = Date.now();
      try {
        const m = await market(asset, frame, { skipPersist: true });
        const tMarket = Date.now() - t0;
        // CONFIRMED_BAR_LOCK: only bars whose candle has actually closed.
        const now = Date.now();
        const closed = m.bars.filter((b) => b.confirmed && (b.time + frame * 60) * 1000 <= now);
        const lastClosed = closed.at(-1);
        if (!lastClosed) return { target, error: "no closed bar", items: [] as never[] };
        const closedMarket = { ...m, bars: closed };
        const tCtx0 = Date.now();
        const ctx = await gateContext(asset, frame);
        const tCtx = Date.now() - tCtx0;
        const barClose = lastClosed.time + frame * 60;
        const ref = referenceLevels(closed, frame);
        // GAP_RISK_CAP: how far a stop can be jumped by the next open.
        let maxGapPct = 0;
        for (let i = Math.max(1, closed.length - 60); i < closed.length; i += 1) {
          const prev = Number(closed[i - 1].close);
          const open = Number(closed[i].open);
          if (prev > 0) maxGapPct = Math.max(maxGapPct, Math.abs(open / prev - 1));
        }
        barsByKey.set(`${asset}:${frame}`, closed);
        const items = STRATEGIES.map((strategy) => {
          const stat = statFor(strategy.id, asset, frame);
          const plan = strategy.plan(closed, frame, { asset });
          // No entry right now: still publish the stance and the levels that would trigger it.
          const flat =
            !plan && ref.price && ref.atr
              ? {
                  side: "FLAT" as const,
                  entry: ref.price,
                  stop: ref.trend >= 0 ? ref.price - 2 * ref.atr : ref.price + 2 * ref.atr,
                  target: ref.trend >= 0 ? ref.price + 4 * ref.atr : ref.price - 4 * ref.atr,
                  rule: `لا إشارة الآن · تفعيل شراء فوق ${ref.hi20 ? ref.hi20.toFixed(4) : "—"} أو بيع تحت ${ref.lo20 ? ref.lo20.toFixed(4) : "—"} · RSI ${ref.rsi ? ref.rsi.toFixed(1) : "—"}`,
                }
              : null;
          const effective = plan ?? flat;
          const risk = effective ? Math.abs(effective.entry - effective.stop) : 0;
          const costToRisk = risk > 0 ? (effective!.entry * roundTripBps(costs)) / 10000 / risk : 1;
          const costCap = costCapFor(frame);
          const costOk = costToRisk <= costCap;
          const gapRiskPct = effective && risk > 0 ? maxGapPct / (risk / effective.entry) : 0;
          const gapOk = !effective || risk <= 0 || gapRiskPct <= 1;
          const certified = Boolean(stat?.certified);
          const candidate = (stat as { candidate?: boolean } | null)?.candidate === true;
          // A candidate may trade on paper so a real sample can accumulate; it is
          // never labelled certified and never executes anything real.
          const strategyGate = {
            ok: certified || candidate,
            detail: stat
              ? `${
                  (stat as { researchOnly?: boolean }).researchOnly
                    ? "RESEARCH_ONLY — متوقف لحد إعادة القياس على بيانات Exness"
                    : certified
                      ? "معتمد"
                      : candidate
                        ? "مرشح — ورقي فقط"
                        : "غير معتمد"
                } · net ${stat.netR}R (gross ${stat.grossR}R) · ${stat.trades} trades · ${(stat as { dsr?: number }).dsr ? `DSR ${(stat as { dsr?: number }).dsr} · ` : ""}${stat.period} · ${stat.source}${
                  (stat as { researchReason?: string }).researchReason
                    ? ` · ${(stat as { researchReason?: string }).researchReason}`
                    : ""
                }`
              : "لا يوجد باكتيست لهذا الأصل/الفريم",
          };
          const decision = eligibility(asset, closedMarket.bars, m.gaps, m.q?.at, now, {
            calendarAvailable: ctx.calendar.available,
            calendarDetail: ctx.calendarDetail,
            risk: { ok: ctx.risk.ok, detail: ctx.risk.detail },
            quoteAvailable: Boolean(m.q?.last ?? m.q?.at),
            strategy: strategyGate,
            setup: plan
              ? {
                  side: plan.side,
                  entry: plan.entry.toFixed(4),
                  stop: plan.stop.toFixed(4),
                  target: plan.target.toFixed(4),
                  riskPerUnit: risk.toFixed(4),
                  rewardPerUnit: (2 * risk).toFixed(4),
                  rule: plan.rule,
                  strategy: strategy.id,
                  costToRisk,
                  execution: costs.execution,
                  broker: BROKERS[activeBroker()].label,
                  brokerBps: roundTripBps(costs),
                }
              : null,
          });
          const gates = [
            ...decision.gates,
            {
              id: "COST_TO_RISK",
              status: costOk ? ("PASS" as const) : ("FAIL" as const),
              detail: `${(costToRisk * 100).toFixed(1)}% of R round-trip (limit ${costCap * 100}%) · ${costs.execution} ${roundTripBps(costs)} bps`,
            },
            {
              id: "EXECUTION_MODEL",
              status: "PASS" as const,
              detail: `paper · ${BROKERS[activeBroker()].label} ${roundTripBps(costs)}bps round trip · stop-before-target · gaps fill at open · net is the headline`,
            },
            {
              id: "GAP_RISK_CAP",
              status: gapOk ? ("PASS" as const) : ("FAIL" as const),
              detail: `أكبر جاب آخر 60 شمعة ${(maxGapPct * 100).toFixed(2)}% · وقف ${effective && effective.entry ? ((risk / effective.entry) * 100).toFixed(2) : "—"}% · جاب/وقف ${gapRiskPct.toFixed(2)}x (حد 1.0x)`,
            },
          ];
          const reasons = [...decision.reasons];
          if (plan && !costOk) reasons.push("COST_TO_RISK");
          if (plan && !gapOk) reasons.push("GAP_RISK_CAP");
          return {
            strategy,
            stat,
            plan,
            effective,
            risk,
            costToRisk,
            costOk,
            gapOk,
            certified,
            candidate,
            decision,
            gates,
            reasons,
            barClose,
            riskState: ctx.risk,
          };
        });
        return { target, items, error: "", tMarket, tCtx, tTotal: Date.now() - t0 };
      } catch (error) {
        return {
          target,
          items: [] as never[],
          error: error instanceof Error ? error.message.slice(0, 120) : "error",
          tMarket: Date.now() - t0,
          tCtx: 0,
          tTotal: Date.now() - t0,
        };
      }
    }),
  );

  // ---- PORTFOLIO_HEAT: one open entry per asset keeps total heat at 1% ----
  const openPerAsset: Record<string, number> = {};
  let openCryptoPct = 0;
  const HEAT_CAP_PCT = 1;
  // The ledger caps are read once per run, so every strategy in the same run
  // would see the same headroom and the run could overshoot its own cap.
  // These counters make the caps hold inside the run too (EXP-018).
  let emittedBook = 0;
  const emittedPerAsset: Record<string, number> = {};

  for (const bundle of perTarget) {
    const { asset, frame } = bundle.target;
    if (bundle.error) {
      results.push({ asset, frame, error: bundle.error, tTotal: bundle.tTotal });
      continue;
    }
    for (const item of bundle.items ?? []) {
      const { strategy, stat, plan, effective, risk, costToRisk, costOk, gapOk, certified, candidate, decision, gates, reasons, barClose } = item;
      // Only a certified strategy, or a candidate trading paper to build its
      // sample, may emit. A strategy whose own backtest is negative or too
      // thin never becomes a recommendation just because the market moved.
      const strategyOk = certified || candidate;
      const scopeOk = inLiveScope(asset, frame, strategy.id);
      const wanted =
        Boolean(plan) && decision.decision !== "NO_TRADE" && costOk && gapOk && strategyOk && scopeOk;
      const rs = item.riskState;
      const emittedAsset = emittedPerAsset[asset] ?? 0;
      const bookNow = (rs?.signals24h ?? 0) + emittedBook;
      const assetNow = (rs?.perAsset24h ?? 0) + emittedAsset;
      const openNow = (rs?.openForAsset ?? 0) + emittedAsset;
      const capProblems: string[] = [];
      if (assetNow >= MAX_SIGNALS_PER_ASSET_24H)
        capProblems.push(`${asset} ${assetNow}/${MAX_SIGNALS_PER_ASSET_24H} setups in 24h`);
      if (bookNow >= MAX_SIGNALS_PER_24H)
        capProblems.push(`book ${bookNow}/${MAX_SIGNALS_PER_24H} setups in 24h`);
      if (openNow >= MAX_OPEN_PER_ASSET)
        capProblems.push(`${asset} ${openNow}/${MAX_OPEN_PER_ASSET} open`);
      const capOk = capProblems.length === 0;
      const heatUsed = openPerAsset[asset] ?? 0;
      // The crypto trio moves together (BTC/ETH 0.84, BTC/BNB 0.73), so the
      // cluster carries one 2% budget instead of 1% per asset (EXP-019).
      const isCrypto = CRYPTO_CLUSTER.includes(asset);
      const clusterUsed = isCrypto ? openCryptoPct : 0;
      const perAssetOk = heatUsed + RISK_PER_TRADE_PCT <= HEAT_CAP_PCT;
      const clusterOk = !isCrypto || clusterUsed + RISK_PER_TRADE_PCT <= CRYPTO_HEAT_CAP_PCT;
      const heatOk = !wanted || (perAssetOk && clusterOk);
      const shown = wanted && capOk && heatOk;
      if (shown && heatOk) {
        openPerAsset[asset] = heatUsed + RISK_PER_TRADE_PCT;
        if (isCrypto) openCryptoPct = clusterUsed + RISK_PER_TRADE_PCT;
      }
      const capGate = !wanted || capOk
        ? null
        : {
            id: "ACCOUNT_RISK",
            status: "BLOCKED" as const,
            detail: `in-run cap: ${capProblems.join("; ")}`,
          };
      const scopeGate = scopeOk
        ? null
        : {
            id: "LIVE_SCOPE",
            status: "BLOCKED" as const,
            detail: `${asset} ${frame}m ${strategy.id}: RESEARCH_ONLY — المحرك الحي شغال على XAU يومي باستراتيجية TURTLE55-v1 بس، على بيانات Exness الحقيقية`,
          };
      const finalGates = [
        ...gates.filter((g) => !(capGate && g.id === "ACCOUNT_RISK")),
        ...(capGate ? [capGate] : []),
        ...(scopeGate ? [scopeGate] : []),
        {
          id: "PORTFOLIO_HEAT",
          status: heatOk ? ("PASS" as const) : ("FAIL" as const),
          detail: `${heatUsed}% من ${HEAT_CAP_PCT}% على ${asset}${isCrypto ? ` · كريبتو ${clusterUsed}% من ${CRYPTO_HEAT_CAP_PCT}%` : ""} · كل صفقة ${RISK_PER_TRADE_PCT}%`,
        },
      ];
      const gateReasons = [
        ...reasons,
        ...(capGate ? ["ACCOUNT_RISK"] : []),
        ...(!strategyOk && Boolean(plan) && decision.decision !== "NO_TRADE" ? ["VALIDATED_STRATEGY"] : []),
        ...(!scopeOk && Boolean(plan) && decision.decision !== "NO_TRADE" ? ["RESEARCH_ONLY"] : []),
      ];
      const baseReasons = gateReasons;
      const finalReasons = heatOk ? baseReasons : [...baseReasons, "PORTFOLIO_HEAT"];
      if (shown) {
        emittedBook += 1;
        emittedPerAsset[asset] = emittedAsset + 1;
      }
      const evidenceHash = `${decision.evidenceHash}:${strategy.id}`.slice(0, 120);
      const qty = plan && risk > 0 ? (PAPER_EQUITY_USD * (RISK_PER_TRADE_PCT / 100)) / risk : null;
      const row = {
        asset,
        intervalMinutes: frame,
        decision: shown && plan ? plan.side : "NO_TRADE",
        reasons: finalReasons,
        gates: finalGates,
        evidenceHash,
        asOf: barClose,
        setup: effective
          ? {
              strategy: strategy.id,
              side: effective.side,
              entry: effective.entry.toFixed(4),
              stop: effective.stop.toFixed(4),
              target: effective.target.toFixed(4),
              rr: "1:2",
              qty: qty ? qty.toFixed(8) : null,
              riskUsd: (PAPER_EQUITY_USD * RISK_PER_TRADE_PCT) / 100,
              paper: true,
              certified,
              candidate,
              certification: (stat as { certification?: unknown } | null)?.certification ?? null,
              paperOnly: !certified,
              management:
                strategy.id === "TURTLE55-v1"
                  ? "channel20_exit"
                  : candidate
                    ? "trail_1.5atr_after_1r"
                    : null,
              netR: stat?.netR ?? null,
              grossR: stat?.grossR ?? null,
              trades: stat?.trades ?? 0,
              winRate: stat?.winRate ?? 0,
              profitFactor: (stat as { profitFactor?: number } | null)?.profitFactor ?? null,
              maxDrawdownR: stat?.maxDrawdownR ?? null,
              tStat: stat?.tStat ?? 0,
              oosNetR: stat?.oosNetR ?? null,
              oosTrades: stat?.oosTrades ?? 0,
              period: stat?.period ?? null,
              source: stat?.source ?? null,
              costToRisk: +costToRisk.toFixed(4),
              execution: brokerCost(asset).execution,
              broker: BROKERS[activeBroker()].label,
              brokerBps: roundTripBps(brokerCost(asset)),
              rule: effective.rule,
              trigger: plan ? "entry" : "watch",
            }
          : null,
      } satisfies Pending;
      pending.push(row);
      results.push({
        strategy: strategy.id,
        asset,
        frame,
        decision: row.decision,
        state: plan ? plan.side : effective ? "FLAT" : "NO_DATA",
        certified,
        entry: effective?.entry ?? null,
        stop: effective?.stop ?? null,
        target: effective?.target ?? null,
        costToRisk: +costToRisk.toFixed(4),
        netR: stat?.netR ?? null,
        grossR: stat?.grossR ?? null,
        trades: stat?.trades ?? 0,
        oosNetR: stat?.oosNetR ?? null,
        heatOk,
        evidenceHash,
        reasons: finalReasons,
        gates: finalGates.map((g) => `${g.id}:${g.status}`),
        blocked: finalGates
          .filter((g) => g.status !== "PASS")
          .map((g) => `${g.id}: ${g.detail}`),
        barClose: new Date(barClose * 1000).toISOString(),
        timings: { market: bundle.tMarket, ctx: bundle.tCtx, target: bundle.tTotal },
      });
    }
  }

  // ---- one read + one bulk write for the whole run ----
  // The journal write must never take the evaluation down with it: if the
  // database is unavailable the computed rows still go back to the caller.
  const journalError = { message: "" };
  const seen = new Map<string, string>();
  const insertedIds = new Map<string, string>();
  const scored: Record<string, unknown>[] = [];
  try {
  const freshSince = new Date(Date.now() - 6 * 3600 * 1000);
  const recent = await db
    .select({
      id: signalJournal.id,
      asset: signalJournal.asset,
      frame: signalJournal.intervalMinutes,
      hash: signalJournal.evidenceHash,
    })
    .from(signalJournal)
    .where(gte(signalJournal.createdAt, freshSince));
  for (const r of recent) seen.set(`${r.asset}:${r.frame}:${r.hash}`, r.id);
  const toInsert = pending.filter((r) => !seen.has(`${r.asset}:${r.intervalMinutes}:${r.evidenceHash}`));
  if (toInsert.length) {
    const written = await db.insert(signalJournal).values(toInsert).returning({
      id: signalJournal.id,
      asset: signalJournal.asset,
      frame: signalJournal.intervalMinutes,
      hash: signalJournal.evidenceHash,
    });
    for (const w of written) insertedIds.set(`${w.asset}:${w.frame}:${w.hash}`, w.id);
  }

  // ---- paper outcome tracking: score every emitted setup against the bars that
  // followed it, so live paper results can be compared with the backtest ----
  const trackWork = async () => {
    const since = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    const open = await db
      .select({
        id: signalJournal.id,
        asset: signalJournal.asset,
        intervalMinutes: signalJournal.intervalMinutes,
        asOf: signalJournal.asOf,
        setup: signalJournal.setup,
      })
      .from(signalJournal)
      .where(and(ne(signalJournal.decision, "NO_TRADE"), gte(signalJournal.createdAt, since)))
      .limit(10);

    for (const row of open) {
      const setup = (row.setup ?? null) as Record<string, unknown> | null;
      if (!setup || setup.outcome) continue;
      const bars = barsByKey.get(`${row.asset}:${row.intervalMinutes}`);
      if (!bars?.length) continue;
      const side = String(setup.side);
      const entry = Number(setup.entry);
      const stop = Number(setup.stop);
      const target = Number(setup.target);
      if (!Number.isFinite(entry) || !Number.isFinite(stop) || !Number.isFinite(target)) continue;
      const risk = Math.abs(entry - stop);
      if (!(risk > 0)) continue;
      let outcome: string | null = null;
      let exit = 0;
      const channelExit = setup.management === "channel20_exit";
      for (let bi = 0; bi < bars.length; bi += 1) {
        const bar = bars[bi];
        if (bar.time < row.asOf) continue;
        if (channelExit && bi >= 21) {
          const channel = bars.slice(bi - 20, bi);
          const low20 = Math.min(...channel.map((x) => Number(x.low)));
          const high20 = Math.max(...channel.map((x) => Number(x.high)));
          const closePx = Number(bar.close);
          if (side === "BUY" && closePx < low20) {
            exit = closePx;
            outcome = "channel";
            break;
          }
          if (side === "SELL" && closePx > high20) {
            exit = closePx;
            outcome = "channel";
            break;
          }
        }
        const high = Number(bar.high);
        const low = Number(bar.low);
        const openPx = Number(bar.open);
        const stopHit = side === "BUY" ? low <= stop : high >= stop;
        const targetHit = side === "BUY" ? high >= target : low <= target;
        if (stopHit) {
          const gapped = side === "BUY" ? openPx < stop : openPx > stop;
          exit = gapped ? openPx : stop;
          outcome = "stop";
          break;
        }
        if (targetHit) {
          exit = target;
          outcome = "target";
          break;
        }
      }
      if (!outcome) continue;
      const rMultiple = +(((side === "BUY" ? exit - entry : entry - exit) / risk)).toFixed(3);
      await db
        .update(signalJournal)
        .set({ setup: { ...setup, outcome, rMultiple, closedAt: Date.now() } })
        .where(eq(signalJournal.id, row.id));
      scored.push({ id: row.id, asset: row.asset, frame: row.intervalMinutes, strategy: setup.strategy, outcome, rMultiple });
    }
  };
  try {
    // Scoring is best-effort and must never hold up the evaluation run.
    await Promise.race([
      trackWork(),
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ]);
  } catch {
    // ignore: the next run will try again
  }

  } catch (error) {
    journalError.message = error instanceof Error ? error.message.slice(0, 160) : "journal_write_failed";
  }

  const notifications: string[] = [];
  for (const row of results) {
    const key = `${row.asset}:${row.frame}:${row.evidenceHash}`;
    row.journalId = insertedIds.get(key) ?? seen.get(key) ?? null;
    row.inserted = insertedIds.has(key);
    if (row.inserted && row.decision !== "NO_TRADE" && row.entry != null) {
      const text = [
        `APEX QUANT — ${row.strategy}`,
        `${row.asset}/${row.frame}m ${row.decision} @ ${row.entry}`,
        `وقف ${row.stop} · هدف ${row.target} (1:2)`,
        `صافي ${row.netR ?? "?"}R / خام ${row.grossR ?? "?"}R · ${row.trades ?? 0} صفقة · OOS ${row.oosNetR ?? "?"}R`,
        `${row.certified ? "معتمد" : "غير معتمد"} · تكلفة ${(Number(row.costToRisk) * 100).toFixed(1)}% من R`,
      ].join("\n");
      notifications.push(`${row.strategy} ${row.asset}/${row.frame}: ${(await notifyTelegram(text)).detail}`);
    }
  }
  rows.push(...results);

  // ---- alert rules ----
  const alerts: unknown[] = [];
  try {
    const rules = await db.select().from(alertRules).where(eq(alertRules.enabled, true)).limit(200);
    for (const rule of rules) {
      try {
        const frame = rule.asset === "XAU" ? 1440 : 60;
        const m = await market(rule.asset as "BTC" | "XAU" | "EUR", frame, { skipPersist: true });
        const a = m.bars.length ? analyze(m.bars, frame) : null;
        const price = Number(m.q?.last ?? m.bars.at(-1)?.close ?? 0);
        const bps =
          m.q?.book && Number(m.q.book.mid) > 0
            ? (Number(m.q.book.spread) / Number(m.q.book.mid)) * 10000
            : 0;
        const observed =
          rule.metric === "price_above" || rule.metric === "price_below"
            ? price
            : rule.metric === "spread_bps_above"
              ? bps
              : a?.rsi ?? NaN;
        if (!Number.isFinite(observed)) continue;
        const threshold = Number(rule.threshold);
        const hit =
          rule.metric === "price_above" || rule.metric === "rsi_above" || rule.metric === "spread_bps_above"
            ? observed >= threshold
            : observed <= threshold;
        if (!hit) continue;
        if (rule.lastTriggeredAt && Date.now() - rule.lastTriggeredAt.getTime() < ALERT_COOLDOWN_MS) continue;
        await db.insert(alertEvents).values({
          ruleId: rule.id,
          owner: rule.owner,
          asset: rule.asset,
          metric: rule.metric,
          observed: observed.toFixed(4),
          threshold: rule.threshold,
        });
        await db.update(alertRules).set({ lastTriggeredAt: new Date() }).where(eq(alertRules.id, rule.id));
        alerts.push({ rule: rule.id, asset: rule.asset, metric: rule.metric, observed });
      } catch {
        // one bad rule never blocks the rest
      }
    }
  } catch (error) {
    alerts.push({ error: error instanceof Error ? error.message.slice(0, 80) : "error" });
  }

  return Response.json(
    {
      ok: true,
      startedAt,
      finishedAt: new Date().toISOString(),
      elapsedMs: Date.now() - Date.parse(startedAt),
      journalError: journalError.message || null,
      rows,
      scored,
      alerts,
      notifications,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: Request) {
  return GET(req);
}
