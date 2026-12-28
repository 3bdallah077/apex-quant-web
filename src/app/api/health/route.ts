import { db, hasDatabase } from "@/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  const base = {
    version: "0.2.0",
    databaseConfigured: hasDatabase,
    decisionGate: "NO_TRADE",
    timestamp: new Date().toISOString(),
  };
  if (!hasDatabase) {
    return Response.json(
      { ok: true, database: "UNCONFIGURED", ...base },
      { status: 200 },
    );
  }
  try {
    await db.execute(sql`select 1`);
    return Response.json({ ok: true, database: "CONNECTED", ...base });
  } catch {
    return Response.json(
      { ok: false, database: "ERROR", ...base },
      { status: 500 },
    );
  }
}
