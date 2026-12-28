import { sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import statsFile from "@/engine/stats.json";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type StatRow = {
  strategy: string;
  asset: string;
  frame: number;
  profitFactor?: number;
  maxDrawdownR?: number;
  candidate?: boolean;
};

const STATS = statsFile as StatRow[];

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given =
    req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret");
  if (!secret || given !== secret) return Response.json({ error: "UNAUTHORISED" }, { status: 401 });
  if (!hasDatabase) return Response.json({ error: "DATABASE_UNAVAILABLE" }, { status: 503 });

  const result = await db.execute(sql`
    select id, asset, interval_minutes as frame, setup->>'strategy' as strategy
    from signal_journal
    where setup is not null and setup->>'strategy' is not null
    limit 400
  `);
  const rows = ((result as unknown as { rows?: Record<string, unknown>[] }).rows ?? []) as {
    id: string;
    asset: string;
    frame: number;
    strategy: string;
  }[];

  let updated = 0;
  for (const row of rows) {
    const stat = STATS.find(
      (s) => s.strategy === row.strategy && s.asset === row.asset && Number(s.frame) === Number(row.frame),
    );
    if (!stat) continue;
    await db.execute(sql`
      update signal_journal
      set setup = setup || jsonb_build_object(
        'profitFactor', ${stat.profitFactor ?? null}::numeric,
        'maxDrawdownR', ${stat.maxDrawdownR ?? null}::numeric,
        'candidate', ${stat.candidate === true}::boolean
      )
      where id = ${row.id}
    `);
    updated += 1;
  }
  return Response.json({ scanned: rows.length, updated });
}
