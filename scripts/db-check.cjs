const { Client } = require("pg");
require("dotenv").config({ path: ".env.local" });

(async () => {
  const c = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  const q = await c.query(
    `select asset, interval_minutes, decision, count(*)::int n, max(created_at) last
       from signal_journal
      where created_at >= now() - interval '24 hours' and decision <> 'NO_TRADE'
      group by 1,2,3 order by last desc`,
  );
  console.log("non-NO_TRADE in 24h:", JSON.stringify(q.rows));
  const q2 = await c.query(
    `select count(*)::int n from signal_journal
      where created_at >= now() - interval '24 hours' and decision <> 'NO_TRADE' and setup ? 'netR'`,
  );
  console.log("with netR:", JSON.stringify(q2.rows));
  const q3 = await c.query(
    `select count(*)::int n from signal_journal where created_at >= now() - interval '24 hours'`,
  );
  console.log("total rows 24h:", JSON.stringify(q3.rows));
  await c.end();
})().catch((e) => {
  console.error("ERR", e.message);
  process.exit(1);
});
