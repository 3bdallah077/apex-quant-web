import { desc, gte } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import { signalJournal } from "@/db/schema";
import statsFile from "@/engine/stats.json";

export const dynamic = "force-dynamic";

// The database read is slow from the edge (tens of seconds under load), so the
// journal is served from a short-lived cache and the cache survives errors:
// a stale copy beats an empty panel.
type Row = {
  id: string;
  asset: string;
  intervalMinutes: number;
  decision: string;
  reasons: unknown;
  gates: unknown;
  evidenceHash: string;
  asOf: number;
  createdAt: Date;
  setup: Record<string, unknown> | null;
};

const cache: { at: number; rows: Row[] | null; inflight: Promise<Row[]> | null } = {
  at: 0,
  rows: null,
  inflight: null,
};
const TTL = 45_000;

async function load(): Promise<Row[]> {
  const rows = await db
    .select({
      id: signalJournal.id,
      asset: signalJournal.asset,
      intervalMinutes: signalJournal.intervalMinutes,
      decision: signalJournal.decision,
      reasons: signalJournal.reasons,
      gates: signalJournal.gates,
      evidenceHash: signalJournal.evidenceHash,
      asOf: signalJournal.asOf,
      createdAt: signalJournal.createdAt,
      setup: signalJournal.setup,
    })
    .from(signalJournal)
    .where(gte(signalJournal.createdAt, new Date(Date.now() - 3 * 24 * 3600 * 1000)))
    .orderBy(desc(signalJournal.createdAt))
    .limit(220);
  return rows.map((r) => {
    const setup = (r.setup ?? null) as Record<string, unknown> | null;
    // Legacy rows predate the cost model: they have no net number at all.
    const legacy = !setup || !("netR" in setup);
    return {
      id: r.id,
      asset: r.asset,
      intervalMinutes: r.intervalMinutes,
      decision: r.decision,
      reasons: r.reasons,
      gates: r.gates,
      evidenceHash: r.evidenceHash,
      asOf: r.asOf,
      createdAt: r.createdAt,
      // Certification is a property of the strategy row, not of the moment the
      // journal row was written: serve the current verdict with its criteria.
      setup: setup
        ? {
            ...setup,
            ...(() => {
              const stat = (statsFile as {
                strategy: string; asset: string; frame: number;
                certified?: boolean; candidate?: boolean; certification?: unknown;
                researchOnly?: boolean; researchReason?: string; dsr?: number;
                netR?: number; grossR?: number; trades?: number; winRate?: number;
                profitFactor?: number | null; maxDrawdownR?: number; tStat?: number;
                oosNetR?: number | null; oosTrades?: number; period?: string; source?: string;
                totalR?: number;
              }[]).find(
                (x) =>
                  x.strategy === setup.strategy &&
                  x.asset === r.asset &&
                  x.frame === r.intervalMinutes,
              );
              return stat
                ? {
                    certified: stat.certified === true && !legacy,
                    candidate: stat.candidate === true,
                    certification: stat.certification ?? null,
                    researchOnly: stat.researchOnly === true,
                    researchReason: stat.researchReason ?? null,
                    dsr: stat.dsr ?? null,
                    netR: stat.netR ?? null,
                    grossR: stat.grossR ?? null,
                    trades: stat.trades ?? 0,
                    winRate: stat.winRate ?? 0,
                    profitFactor: stat.profitFactor ?? null,
                    maxDrawdownR: stat.maxDrawdownR ?? null,
                    tStat: stat.tStat ?? 0,
                    oosNetR: stat.oosNetR ?? null,
                    oosTrades: stat.oosTrades ?? 0,
                    period: stat.period ?? null,
                    source: stat.source ?? null,
                    totalR: stat.totalR ?? null,
                  }
                : { certified: false };
            })(),
            legacy,
          }
        : null,
    };
  });
}

export async function GET() {
  if (!hasDatabase) return Response.json([], { headers: { "Cache-Control": "no-store" } });

  const fresh = cache.rows && Date.now() - cache.at < TTL;
  if (fresh) return Response.json(cache.rows, { headers: { "Cache-Control": "no-store", "x-journal-cache": "hit" } });

  try {
    if (!cache.inflight) {
      cache.inflight = load().finally(() => {
        cache.inflight = null;
      });
    }
    const rows = await cache.inflight;
    cache.rows = rows;
    cache.at = Date.now();
    return Response.json(rows, { headers: { "Cache-Control": "no-store", "x-journal-cache": "miss" } });
  } catch (error) {
    if (cache.rows) {
      return Response.json(cache.rows, {
        headers: { "Cache-Control": "no-store", "x-journal-cache": "stale" },
      });
    }
    return Response.json(
      { rows: [], error: error instanceof Error ? error.message.slice(0, 300) : "error" },
      { status: 200, headers: { "Cache-Control": "no-store", "x-journal-error": "1" } },
    );
  }
}
