import { sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const runtime = "nodejs";

/** Read-only health view of the autonomous loop. Guarded by CRON_SECRET. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given =
    req.headers.get("x-cron-secret") ??
    new URL(req.url).searchParams.get("secret");
  if (!secret || given !== secret)
    return Response.json({ error: "UNAUTHORISED" }, { status: 401 });
  if (!hasDatabase) return Response.json({ error: "DATABASE_UNAVAILABLE" }, { status: 503 });

  const out: Record<string, unknown> = {};
  try {
    const jobs = await db.execute(
      sql`select jobid, jobname, schedule, active from cron.job order by jobid`,
    );
    out.jobs = (jobs as { rows?: unknown }).rows ?? jobs;
  } catch (e) {
    out.jobs = e instanceof Error ? e.message.slice(0, 120) : "error";
  }
  try {
    const runs = await db.execute(
      sql`select jobid, status, return_message, start_time, end_time from cron.job_run_details order by start_time desc limit 8`,
    );
    out.runs = (runs as { rows?: unknown }).rows ?? runs;
  } catch (e) {
    out.runs = e instanceof Error ? e.message.slice(0, 120) : "error";
  }
  try {
    const rows = await db.execute(
      sql`select id, asset, interval_minutes, decision, reasons, evidence_hash, setup, created_at from signal_journal order by created_at desc limit 12`,
    );
    out.journal = (rows as { rows?: unknown }).rows ?? rows;
  } catch (e) {
    out.journal = e instanceof Error ? e.message.slice(0, 120) : "error";
  }
  try {
    const agg = await db.execute(
      sql`select asset, count(*)::int as n24,
                 count(*) filter (where created_at >= now() - interval '4 hours')::int as open4h,
                 min(created_at) as first_at, max(created_at) as last_at
          from signal_journal
          where created_at >= now() - interval '24 hours'
            and decision in ('BUY','SELL') and setup ? 'netR'
          group by asset order by n24 desc`,
    );
    out.capAgg = (agg as { rows?: unknown }).rows ?? agg;
  } catch (e) {
    out.capAgg = e instanceof Error ? e.message.slice(0, 120) : "error";
  }
  try {
    const cap = await db.execute(
      sql`select id, asset, interval_minutes, decision, created_at,
                 (setup ? 'netR') as has_net
          from signal_journal
          where created_at >= now() - interval '24 hours'
          order by created_at desc limit 30`,
    );
    out.capRows = (cap as { rows?: unknown }).rows ?? cap;
  } catch (e) {
    out.capRows = e instanceof Error ? e.message.slice(0, 120) : "error";
  }
  return Response.json(out, { headers: { "Cache-Control": "no-store" } });
}
