import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  candleRevisions,
  executedTrades,
  feedGaps,
  tradeWatermarks,
} from "../src/db/schema";
import {
  persistConfirmedCandlesDb,
  reconcileExecutedTradesDb,
  listCandleRevisionsDb,
} from "../src/engine/persistence";
import type { Bar } from "../src/engine/core";

const PROVIDER = "TEST_DRILL";
const ASSET = "BTC_TEST";
const bars: Bar[] = Array.from({ length: 66 }, (_, i) => {
  const px = (50000 + i * 10).toFixed(2);
  return {
    time: 1700002800 + i * 3600,
    open: px,
    high: (50005 + i * 10).toFixed(2),
    low: (49995 + i * 10).toFixed(2),
    close: px,
    volume: "1.5",
    confirmed: true,
    count: 42,
  };
});

async function cleanup() {
  await db
    .delete(candleRevisions)
    .where(
      and(
        eq(candleRevisions.provider, PROVIDER),
        eq(candleRevisions.asset, ASSET),
      ),
    );
  await db
    .delete(feedGaps)
    .where(and(eq(feedGaps.provider, PROVIDER), eq(feedGaps.asset, ASSET)));
  await db
    .delete(executedTrades)
    .where(
      and(
        eq(executedTrades.provider, PROVIDER),
        eq(executedTrades.asset, ASSET),
      ),
    );
  await db
    .delete(tradeWatermarks)
    .where(
      and(
        eq(tradeWatermarks.provider, PROVIDER),
        eq(tradeWatermarks.asset, ASSET),
      ),
    );
}

async function main() {
  try {
    await cleanup();
    const baseT = 1_700_000_000_000;

    // 1. Insert 60 confirmed bars + 1 unconfirmed (ignored)
    const s1 = await persistConfirmedCandlesDb(
      PROVIDER,
      ASSET,
      60,
      [...bars.slice(0, 60), { ...bars[60], confirmed: false }],
      { receivedAt: baseT, sourceEvent: "rest_sync" },
    );
    assert.equal(s1.inserted, 60);
    assert.equal(s1.ignoredUnconfirmed, 1);

    // 2. Idempotent re-sync
    const s2 = await persistConfirmedCandlesDb(
      PROVIDER,
      ASSET,
      60,
      bars.slice(0, 60),
      { receivedAt: baseT + 1000 },
    );
    assert.equal(s2.unchanged, 60);
    assert.equal(s2.corrections, 0);

    // 3. Correction on bar 55 + gap (bar 60 missing) + bars 61..65
    const corr55: Bar = { ...bars[55], close: "50600.00", high: "50610.00" };
    const s3 = await persistConfirmedCandlesDb(
      PROVIDER,
      ASSET,
      60,
      [corr55, ...bars.slice(56, 60), ...bars.slice(61, 66)],
      { receivedAt: baseT + 5000, sourceEvent: "correction" },
    );
    assert.equal(s3.corrections, 1);
    assert.equal(s3.gapsDetected, 1);
    assert.equal(s3.inserted, 5);

    // 4. Reject revert back to old rev#1 hash
    const s4 = await persistConfirmedCandlesDb(PROVIDER, ASSET, 60, [bars[55]], {
      receivedAt: baseT + 10_000,
    });
    assert.equal(s4.rollbacksRejected, 1);

    // 5. Reject stale timestamp rollback
    const s5 = await persistConfirmedCandlesDb(
      PROVIDER,
      ASSET,
      60,
      [{ ...bars[55], close: "50700.00", high: "50710.00" }],
      { receivedAt: baseT + 2000 },
    );
    assert.equal(s5.rollbacksRejected, 1);

    // 6. Backfill bar 60 (together with neighbours 59 & 61) -> resolves gap
    const s6 = await persistConfirmedCandlesDb(
      PROVIDER,
      ASSET,
      60,
      [bars[59], bars[60], bars[61]],
      { receivedAt: baseT + 15_000, sourceEvent: "replay" },
    );
    assert.equal(s6.inserted, 1);
    assert.equal(s6.gapsResolved, 1);

    // Verify revisions retained in Postgres
    const allRevs = await listCandleRevisionsDb(PROVIDER, ASSET, 60, 100);
    const revs55 = allRevs.filter((r) => r.startTime === bars[55].time);
    assert.equal(revs55.length, 2);

    // 7. Executed trades reconciliation across reconnect
    const t1 = await reconcileExecutedTradesDb([
      {
        provider: PROVIDER,
        asset: ASSET,
        tradeId: "1001",
        tradeTimeMs: baseT,
        price: "60000",
        qty: "0.25",
        side: "buy",
        epoch: 1,
        receivedAt: baseT,
      },
      {
        provider: PROVIDER,
        asset: ASSET,
        tradeId: "1002",
        tradeTimeMs: baseT + 1000,
        price: "60001",
        qty: "0.10",
        side: "sell",
        epoch: 1,
        receivedAt: baseT + 1000,
      },
    ]);
    assert.equal(t1.inserted, 2);
    assert.equal(t1.watermark?.cumulativeDelta, "0.15");

    const t2 = await reconcileExecutedTradesDb(
      [
        {
          provider: PROVIDER,
          asset: ASSET,
          tradeId: "999",
          tradeTimeMs: baseT - 5000,
          price: "59999",
          qty: "1.0",
          side: "buy",
          epoch: 2,
          receivedAt: baseT + 5000,
        },
        {
          provider: PROVIDER,
          asset: ASSET,
          tradeId: "1002",
          tradeTimeMs: baseT + 1000,
          price: "60001",
          qty: "0.10",
          side: "sell",
          epoch: 2,
          receivedAt: baseT + 5000,
        },
        {
          provider: PROVIDER,
          asset: ASSET,
          tradeId: "1003",
          tradeTimeMs: baseT + 2000,
          price: "60005",
          qty: "0.35",
          side: "buy",
          epoch: 2,
          receivedAt: baseT + 5000,
        },
      ],
      { isReconnect: true },
    );
    assert.equal(t2.inserted, 1);
    assert.equal(t2.duplicatesSkipped, 1);
    assert.equal(t2.rollbacksRejected, 1);
    assert.equal(t2.watermark?.cumulativeDelta, "0.5");
    assert.equal(t2.watermark?.tradeCount, 3);
    assert.equal(t2.watermark?.reconnectCount, 1);

    console.log("ALL LIVE SUPABASE POSTGRESQL 17 INTEGRATION TESTS PASSED!");
    console.log(
      JSON.stringify(
        { s1, s2, s3, s4, s5, s6, revs55Count: revs55.length, t1, t2 },
        null,
        2,
      ),
    );
  } finally {
    await cleanup();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
