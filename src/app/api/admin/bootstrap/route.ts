import { sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const runtime = "nodejs";

/**
 * One-shot bootstrap for the autonomous paper-signal loop.
 * Guarded by CRON_SECRET. Idempotent:
 *   1. adds the `setup` column the journal needs,
 *   2. enables pg_cron + pg_net in the database,
 *   3. (re)schedules the 5-minute evaluation call to /api/cron/evaluate.
 * The cron secret is read from the environment, never stored in code.
 */
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given =
    req.headers.get("x-cron-secret") ??
    new URL(req.url).searchParams.get("secret");
  if (!secret || given !== secret)
    return Response.json({ error: "UNAUTHORISED" }, { status: 401 });
  if (!hasDatabase) return Response.json({ error: "DATABASE_UNAVAILABLE" }, { status: 503 });

  const steps: Record<string, string> = {};
  const origin = new URL(req.url).origin;
  const target = `${origin}/api/cron/evaluate`;

  try {
    await db.execute(sql`alter table public.signal_journal add column if not exists setup jsonb`);
    // The journal is read newest-first on every page load; without this index the
    // edge read scans the table and times out under load.
    await db.execute(
      sql`create index if not exists signal_journal_created_at_idx on public.signal_journal (created_at desc)`,
    );
    steps.column = "ok";
  } catch (e) {
    steps.column = e instanceof Error ? e.message.slice(0, 120) : "error";
  }

  try {
    await db.execute(sql`create extension if not exists pg_cron`);
    steps.pg_cron = "ok";
  } catch (e) {
    steps.pg_cron = e instanceof Error ? e.message.slice(0, 120) : "error";
  }

  try {
    await db.execute(sql`create extension if not exists pg_net`);
    steps.pg_net = "ok";
  } catch (e) {
    steps.pg_net = e instanceof Error ? e.message.slice(0, 120) : "error";
  }

  try {
    const jobName = "apex-quant-evaluate";
    await db.execute(sql`select cron.unschedule(${jobName})`).catch(() => undefined);
    // The whole matrix does not fit in one 60s invocation, so the schedule fans
    // out into three calls that run side by side, each well under the limit.
    const groups = ["BTC:1440,XAU:1440,XAU:240,XAU:60,ETH:1440,BNB:1440", "BTC:240,BTC:60,EUR:240,EUR:60,ETH:240"];
    const parts = groups.map((group) => {
      const joiner = target.includes("?") ? "&" : "?";
      return `select net.http_post(url := '${target}${joiner}targets=${group}', headers := jsonb_build_object('content-type','application/json','x-cron-secret','${secret}'), body := '{}'::jsonb, timeout_milliseconds := 45000)`;
    });
    const command = parts.join("; ");
    await db.execute(sql`select cron.schedule(${jobName}, '*/5 * * * *', ${command})`);
    steps.schedule = "ok";
  } catch (e) {
    steps.schedule = e instanceof Error ? e.message.slice(0, 160) : "error";
  }

  let jobs: unknown = null;
  try {
    jobs = await db.execute(
      sql`select jobid, jobname, schedule, active from cron.job order by jobid`,
    );
  } catch {
    jobs = null;
  }

  return Response.json(
    { ok: true, target, steps, jobs: (jobs as { rows?: unknown }).rows ?? jobs },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(req: Request) {
  return POST(req);
}
