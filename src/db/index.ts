import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL;

export const hasDatabase = Boolean(databaseUrl && databaseUrl.trim().length > 0);

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

function createPool(): Pool {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  const needsRelaxedSsl =
    /pooler\.supabase\.com/i.test(databaseUrl) ||
    (/sslmode=require/i.test(databaseUrl) &&
      !/sslmode=verify-full/i.test(databaseUrl));
  const sanitizedUrl = needsRelaxedSsl
    ? databaseUrl.replace(/([?&])sslmode=require(&|$)/i, "$1").replace(/[?&]$/, "")
    : databaseUrl;
  return new Pool({
    connectionString: sanitizedUrl,
    ...(needsRelaxedSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    // The free-tier pooler gets slow under load. A small pool plus a hard
    // statement timeout turns a hang into a fast, visible error instead of a
    // 60s function timeout that leaves the cron looking dead.
    max: 2,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 8_000,
    query_timeout: 9_000,
  });
}

export const pool = hasDatabase
  ? (globalForDb.__arenaNextJsPostgresqlPool ?? createPool())
  : (null as unknown as Pool);

if (hasDatabase && process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = hasDatabase
  ? drizzle(pool, { schema })
  : (null as unknown as ReturnType<typeof drizzle<typeof schema>>);

export function requireDb() {
  if (!hasDatabase || !db) {
    throw new Error("DATABASE_UNAVAILABLE");
  }
  return db;
}
