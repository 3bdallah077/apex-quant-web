import { desc, gte } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import { signalJournal } from "@/db/schema";
import statsFile from "@/engine/stats.json";

export const dynamic = "force-dynamic";

type StatRow = {
  strategy: string;
  asset: string;
  frame: number;
  netR: number;
  winRate: number;
  trades: number;
  oosNetR: number;
  profitFactor?: number;
  candidate?: boolean;
};

const STATS = statsFile as StatRow[];

type Row = {
  asset: string;
  intervalMinutes: number;
  strategy: string;
  n: number;
  wins: number;
  avgR: number;
  lastOutcome: string | null;
  backtestNetR: number | null;
  backtestWinRate: number | null;
  backtestTrades: number | null;
  backtestOosNetR: number | null;
  candidate: boolean;
};

const cache: { at: number; rows: Row[] | null } = { at: 0, rows: null };
const TTL = 45_000;

async function load(): Promise<Row[]> {
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const rows = await db
    .select({
      asset: signalJournal.asset,
      intervalMinutes: signalJournal.intervalMinutes,
      setup: signalJournal.setup,
    })
    .from(signalJournal)
    .where(gte(signalJournal.createdAt, since))
    .orderBy(desc(signalJournal.createdAt))
    .limit(300);

  const groups = new Map<string, { asset: string; frame: number; strategy: string; rs: number[]; last: string | null }>();
  for (const row of rows) {
    const setup = (row.setup ?? null) as Record<string, unknown> | null;
    if (!setup?.strategy || typeof setup.rMultiple !== "number") continue;
    const key = `${setup.strategy}|${row.asset}|${row.intervalMinutes}`;
    const g = groups.get(key) ?? {
      asset: row.asset,
      frame: row.intervalMinutes,
      strategy: String(setup.strategy),
      rs: [],
      last: null,
    };
    g.rs.push(setup.rMultiple as number);
    g.last = g.last ?? (typeof setup.outcome === "string" ? setup.outcome : null);
    groups.set(key, g);
  }

  return [...groups.values()]
    .map((g) => {
      const stat = STATS.find(
        (s) => s.strategy === g.strategy && s.asset === g.asset && Number(s.frame) === g.frame,
      );
      const avgR = g.rs.reduce((a, b) => a + b, 0) / (g.rs.length || 1);
      return {
        asset: g.asset,
        intervalMinutes: g.frame,
        strategy: g.strategy,
        n: g.rs.length,
        wins: g.rs.filter((r) => r > 0).length,
        avgR: +avgR.toFixed(3),
        lastOutcome: g.last,
        backtestNetR: stat?.netR ?? null,
        backtestWinRate: stat?.winRate ?? null,
        backtestTrades: stat?.trades ?? null,
        backtestOosNetR: stat?.oosNetR ?? null,
        candidate: stat?.candidate === true,
      };
    })
    .sort((a, b) => b.n - a.n);
}

export async function GET() {
  if (!hasDatabase) return Response.json([]);
  if (cache.rows && Date.now() - cache.at < TTL) return Response.json(cache.rows);
  try {
    const rows = await load();
    cache.rows = rows;
    cache.at = Date.now();
    return Response.json(rows);
  } catch (error) {
    if (cache.rows) return Response.json(cache.rows);
    return Response.json({ rows: [], error: error instanceof Error ? error.message.slice(0, 200) : "error" });
  }
}
