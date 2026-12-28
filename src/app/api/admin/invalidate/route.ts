import { sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import statsFile from "@/engine/stats.json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type StatRow = {
  strategy: string;
  asset: string;
  frame: number;
  candidate?: boolean;
  certified?: boolean;
};

const STATS = statsFile as StatRow[];
const eligible = (strategy: string, asset: string, frame: number) =>
  STATS.some(
    (r) =>
      r.strategy === strategy &&
      r.asset === asset &&
      r.frame === frame &&
      (r.candidate === true || r.certified === true),
  );

type Row = {
  id: string;
  asset: string;
  interval_minutes: number;
  decision: string;
  strategy: string | null;
};

/**
 * One-off repair: journal rows emitted by a strategy that was never a
 * candidate are marked INVALID with strategy_not_eligible. They stay in the
 * journal as history and stop counting toward the caps and the live record.
 * Guarded by CRON_SECRET; safe to re-run (idempotent).
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given =
    req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret");
  if (!secret || given !== secret)
    return Response.json({ error: "UNAUTHORISED" }, { status: 401 });
  if (!hasDatabase) return Response.json({ error: "DATABASE_UNAVAILABLE" }, { status: 503 });

  const res = await db.execute(sql`
    select id, asset, interval_minutes, decision, setup->>'strategy' as strategy
    from signal_journal
    where decision in ('BUY','SELL')
    order by created_at desc
    limit 200`);
  const rows = (((res as { rows?: unknown }).rows ?? res) as Row[]) ?? [];
  const bad = rows.filter((r) => !r.strategy || !eligible(r.strategy, r.asset, r.interval_minutes));
  for (const r of bad) {
    await db.execute(sql`
      update signal_journal
      set decision = 'INVALID',
          reasons = (coalesce(reasons, '[]'::jsonb) || '["strategy_not_eligible"]'::jsonb)
      where id = ${r.id}::uuid and decision in ('BUY','SELL')`);
  }
  return Response.json(
    {
      scanned: rows.length,
      invalidated: bad.length,
      rows: bad.map((r) => ({
        id: r.id,
        asset: r.asset,
        frame: r.interval_minutes,
        strategy: r.strategy,
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
