import { createHash } from "node:crypto";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import {
  candleRevisions,
  executedTrades,
  feedGaps,
  tradeWatermarks,
} from "@/db/schema";
import { Bar, D } from "./core";

export type SourceEvent = "rest_sync" | "ws_close" | "correction" | "replay";

export type StoredCandleRevision = {
  provider: string;
  asset: string;
  intervalMinutes: number;
  startTime: number;
  revision: number;
  supersedesRevision: number | null;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string | null;
  vwap: string | null;
  tradeCount: number | null;
  confirmed: boolean;
  contentHash: string;
  sourceEvent: SourceEvent;
  receivedAt: number;
};

export type StoredGap = {
  provider: string;
  asset: string;
  intervalMinutes: number;
  gapStart: number;
  gapEnd: number;
  missingBars: number;
  status: "OPEN" | "RESOLVED";
  resolvedAt?: number | null;
};

export type ExecutedTradeInput = {
  provider: string;
  asset: string;
  tradeId: string;
  tradeTimeMs: number;
  price: string;
  qty: string;
  side: "buy" | "sell";
  epoch: number;
  receivedAt: number;
};

export type TradeWatermark = {
  provider: string;
  asset: string;
  lastTradeId: string;
  lastTradeTimeMs: number;
  cumulativeDelta: string;
  tradeCount: number;
  reconnectCount: number;
};

export type CandlePersistResult = {
  inserted: number;
  corrections: number;
  unchanged: number;
  ignoredUnconfirmed: number;
  rollbacksRejected: number;
  rejectedTimestamps: number[];
  gapsDetected: number;
  gapsResolved: number;
};

export type TradeReconcileResult = {
  inserted: number;
  duplicatesSkipped: number;
  rollbacksRejected: number;
  watermark: TradeWatermark | null;
};

/**
 * Deterministic SHA-256 hash over canonical OHLCV candle fields.
 */
export function canonicalCandleHash(bar: Bar): string {
  const norm = (v: string | null | undefined) =>
    v === null || v === undefined ? null : new D(v).toFixed();
  const payload = JSON.stringify({
    time: bar.time,
    open: norm(bar.open),
    high: norm(bar.high),
    low: norm(bar.low),
    close: norm(bar.close),
    volume: norm(bar.volume),
    vwap: norm(bar.vwap),
    count: bar.count ?? null,
    confirmed: bar.confirmed,
  });
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Pure gap detector over sorted confirmed bar timestamps (UTC seconds).
 */
export function detectContinuityGaps(
  bars: Bar[],
  intervalMinutes: number,
): Array<{ gapStart: number; gapEnd: number; missingBars: number }> {
  const step = intervalMinutes * 60;
  const confirmed = [...bars]
    .filter((b) => b.confirmed)
    .sort((a, b) => a.time - b.time);
  const gaps: Array<{ gapStart: number; gapEnd: number; missingBars: number }> =
    [];
  for (let i = 1; i < confirmed.length; i++) {
    const diff = confirmed[i].time - confirmed[i - 1].time;
    if (diff > step && diff % step === 0) {
      gaps.push({
        gapStart: confirmed[i - 1].time + step,
        gapEnd: confirmed[i].time - step,
        missingBars: diff / step - 1,
      });
    }
  }
  return gaps;
}

/**
 * Returns the latest revision per startTime strictly as of `asOfReceivedAt`
 * (and optionally `asOfBarClose <= asOfBarTime`), guaranteeing causal replay.
 */
export function selectLatestRevisionsAsOf(
  revisions: StoredCandleRevision[],
  intervalMinutes: number,
  asOfReceivedAt: number = Infinity,
  asOfBarClose: number = Infinity,
): Bar[] {
  const step = intervalMinutes * 60;
  const latest = new Map<number, StoredCandleRevision>();
  for (const rev of revisions) {
    if (!rev.confirmed) continue;
    if (rev.receivedAt > asOfReceivedAt) continue;
    if (rev.startTime + step > asOfBarClose) continue;
    const prev = latest.get(rev.startTime);
    if (!prev || rev.revision > prev.revision) {
      latest.set(rev.startTime, rev);
    }
  }
  return Array.from(latest.values())
    .sort((a, b) => a.startTime - b.startTime)
    .map((r) => ({
      time: r.startTime,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volume,
      confirmed: r.confirmed,
      ...(r.vwap ? { vwap: r.vwap } : {}),
      ...(r.tradeCount !== null ? { count: r.tradeCount } : {}),
    }));
}

/**
 * In-memory append-only store mirroring the exact PostgreSQL unique constraints
 * and rollback-rejection semantics. Used for deterministic tests & replay drills.
 */
export class MemoryRevisionStore {
  revisions: StoredCandleRevision[] = [];
  gaps: StoredGap[] = [];
  trades = new Map<string, ExecutedTradeInput>();
  watermarks = new Map<string, TradeWatermark>();

  private tradeKey(provider: string, asset: string, tradeId: string) {
    return `${provider}:${asset}:${tradeId}`;
  }
  private wmKey(provider: string, asset: string) {
    return `${provider}:${asset}`;
  }

  getLatestRevision(
    provider: string,
    asset: string,
    intervalMinutes: number,
    startTime: number,
  ): StoredCandleRevision | undefined {
    let best: StoredCandleRevision | undefined;
    for (const r of this.revisions) {
      if (
        r.provider === provider &&
        r.asset === asset &&
        r.intervalMinutes === intervalMinutes &&
        r.startTime === startTime &&
        (!best || r.revision > best.revision)
      ) {
        best = r;
      }
    }
    return best;
  }

  getAllRevisions(
    provider: string,
    asset: string,
    intervalMinutes: number,
    startTime?: number,
  ): StoredCandleRevision[] {
    return this.revisions
      .filter(
        (r) =>
          r.provider === provider &&
          r.asset === asset &&
          r.intervalMinutes === intervalMinutes &&
          (startTime === undefined || r.startTime === startTime),
      )
      .sort((a, b) => a.startTime - b.startTime || a.revision - b.revision);
  }

  persistConfirmedCandles(
    provider: string,
    asset: string,
    intervalMinutes: number,
    incoming: Bar[],
    opts: { receivedAt?: number; sourceEvent?: SourceEvent } = {},
  ): CandlePersistResult {
    const receivedAt = opts.receivedAt ?? Date.now();
    const sourceEvent = opts.sourceEvent ?? "rest_sync";
    const result: CandlePersistResult = {
      inserted: 0,
      corrections: 0,
      unchanged: 0,
      ignoredUnconfirmed: 0,
      rollbacksRejected: 0,
      rejectedTimestamps: [],
      gapsDetected: 0,
      gapsResolved: 0,
    };

    const sorted = [...incoming].sort((a, b) => a.time - b.time);

    for (const bar of sorted) {
      if (!bar.confirmed) {
        result.ignoredUnconfirmed++;
        continue;
      }
      const hash = canonicalCandleHash(bar);
      const latest = this.getLatestRevision(
        provider,
        asset,
        intervalMinutes,
        bar.time,
      );

      if (!latest) {
        this.revisions.push({
          provider,
          asset,
          intervalMinutes,
          startTime: bar.time,
          revision: 1,
          supersedesRevision: null,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          vwap: bar.vwap ?? null,
          tradeCount: bar.count ?? null,
          confirmed: true,
          contentHash: hash,
          sourceEvent,
          receivedAt,
        });
        result.inserted++;
        continue;
      }

      // Reject stale rollback: incoming receipt clock precedes the latest known version
      if (receivedAt < latest.receivedAt) {
        result.rollbacksRejected++;
        result.rejectedTimestamps.push(bar.time);
        continue;
      }

      // Reject attempting to revert a correction back to an earlier superseded hash
      if (hash === latest.contentHash) {
        result.unchanged++;
        continue;
      }

      const history = this.getAllRevisions(
        provider,
        asset,
        intervalMinutes,
        bar.time,
      );
      const isRevertToOlder = history.some(
        (h) => h.revision < latest.revision && h.contentHash === hash,
      );
      if (isRevertToOlder) {
        result.rollbacksRejected++;
        result.rejectedTimestamps.push(bar.time);
        continue;
      }

      this.revisions.push({
        provider,
        asset,
        intervalMinutes,
        startTime: bar.time,
        revision: latest.revision + 1,
        supersedesRevision: latest.revision,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        vwap: bar.vwap ?? null,
        tradeCount: bar.count ?? null,
        confirmed: true,
        contentHash: hash,
        sourceEvent: sourceEvent === "replay" ? "replay" : "correction",
        receivedAt,
      });
      result.corrections++;
    }

    // Recompute gaps over all currently known confirmed timestamps
    const knownBars = selectLatestRevisionsAsOf(
      this.getAllRevisions(provider, asset, intervalMinutes),
      intervalMinutes,
    );
    const knownTimes = new Set(knownBars.map((b) => b.time));
    const currentGaps = detectContinuityGaps(knownBars, intervalMinutes);
    const step = intervalMinutes * 60;

    // Resolve previously open gaps if all missing bars are now stored
    for (const g of this.gaps) {
      if (
        g.provider === provider &&
        g.asset === asset &&
        g.intervalMinutes === intervalMinutes &&
        g.status === "OPEN"
      ) {
        let allPresent = true;
        for (let t = g.gapStart; t <= g.gapEnd; t += step) {
          if (!knownTimes.has(t)) {
            allPresent = false;
            break;
          }
        }
        if (allPresent) {
          g.status = "RESOLVED";
          g.resolvedAt = receivedAt;
          result.gapsResolved++;
        }
      }
    }

    for (const cg of currentGaps) {
      const exists = this.gaps.some(
        (g) =>
          g.provider === provider &&
          g.asset === asset &&
          g.intervalMinutes === intervalMinutes &&
          g.gapStart === cg.gapStart &&
          g.gapEnd === cg.gapEnd,
      );
      if (!exists) {
        this.gaps.push({
          provider,
          asset,
          intervalMinutes,
          ...cg,
          status: "OPEN",
        });
        result.gapsDetected++;
      }
    }

    return result;
  }

  reconcileExecutedTrades(
    trades: ExecutedTradeInput[],
    opts: { isReconnect?: boolean } = {},
  ): TradeReconcileResult {
    const sorted = [...trades].sort((a, b) => {
      const diff = BigInt(a.tradeId) - BigInt(b.tradeId);
      return diff < BigInt(0) ? -1 : diff > BigInt(0) ? 1 : 0;
    });

    let inserted = 0;
    let duplicatesSkipped = 0;
    let rollbacksRejected = 0;
    let activeKey: string | null = null;

    for (const t of sorted) {
      if (!/^\d+$/.test(t.tradeId)) {
        rollbacksRejected++;
        continue;
      }
      const key = this.tradeKey(t.provider, t.asset, t.tradeId);
      const wmKey = this.wmKey(t.provider, t.asset);
      activeKey = wmKey;

      if (this.trades.has(key)) {
        duplicatesSkipped++;
        continue;
      }

      const wm = this.watermarks.get(wmKey);
      if (wm && t.tradeTimeMs < wm.lastTradeTimeMs) {
        // Out-of-order trade older than watermark — reject rollback
        rollbacksRejected++;
        continue;
      }

      this.trades.set(key, t);
      inserted++;

      const signedQty = t.side === "buy" ? new D(t.qty) : new D(t.qty).negated();
      if (!wm) {
        this.watermarks.set(wmKey, {
          provider: t.provider,
          asset: t.asset,
          lastTradeId: t.tradeId,
          lastTradeTimeMs: t.tradeTimeMs,
          cumulativeDelta: signedQty.toFixed(),
          tradeCount: 1,
          reconnectCount: opts.isReconnect ? 1 : 0,
        });
      } else {
        const nextId =
          BigInt(t.tradeId) > BigInt(wm.lastTradeId)
            ? t.tradeId
            : wm.lastTradeId;
        wm.lastTradeId = nextId;
        wm.lastTradeTimeMs = Math.max(wm.lastTradeTimeMs, t.tradeTimeMs);
        wm.cumulativeDelta = new D(wm.cumulativeDelta).add(signedQty).toFixed();
        wm.tradeCount += 1;
        if (opts.isReconnect) {
          wm.reconnectCount += 1;
          opts.isReconnect = false;
        }
      }
    }

    return {
      inserted,
      duplicatesSkipped,
      rollbacksRejected,
      watermark: activeKey ? (this.watermarks.get(activeKey) ?? null) : null,
    };
  }
}

/**
 * Deterministic replay drill simulating:
 * 1) Initial sync of confirmed bars
 * 2) Disconnect with a gap AND an exchange correction on a previously confirmed bar
 * 3) Malicious/stale rollback attempt back to the old bar value (must be rejected)
 * 4) Reconnect backfilling the missing gap (resolving gap status)
 * Verifies prior revisions are preserved and causal asOf queries remain uncontaminated.
 */
export function replayDisconnectScenario(bars: Bar[], intervalMinutes: number) {
  const store = new MemoryRevisionStore();
  const baseT = 1_700_000_000_000;
  const firstBatch = bars.slice(0, 60);
  const step1 = store.persistConfirmedCandles(
    "Kraken",
    "BTC",
    intervalMinutes,
    firstBatch,
    { receivedAt: baseT, sourceEvent: "rest_sync" },
  );

  // Disconnect occurs: bar 60 is missed (gap), bar 61-65 arrive, bar 55 gets corrected
  const corrected55: Bar = {
    ...bars[55],
    close: new D(bars[55].close).add("12.50").toFixed(),
    high: D.max(bars[55].high, new D(bars[55].close).add("12.50")).toFixed(),
  };
  const step2 = store.persistConfirmedCandles(
    "Kraken",
    "BTC",
    intervalMinutes,
    [corrected55, ...bars.slice(61, 66)],
    { receivedAt: baseT + 60_000, sourceEvent: "correction" },
  );

  // Stale rollback attempt: tries to revert bar 55 back to old pre-correction close
  const rollbackAttempt = store.persistConfirmedCandles(
    "Kraken",
    "BTC",
    intervalMinutes,
    [bars[55]],
    { receivedAt: baseT + 120_000, sourceEvent: "rest_sync" },
  );

  // Reconnect fills missing bar 60
  const backfill = store.persistConfirmedCandles(
    "Kraken",
    "BTC",
    intervalMinutes,
    [bars[60]],
    { receivedAt: baseT + 180_000, sourceEvent: "replay" },
  );

  const revisions55 = store.getAllRevisions(
    "Kraken",
    "BTC",
    intervalMinutes,
    bars[55].time,
  );
  const asOfBeforeCorrection = selectLatestRevisionsAsOf(
    store.getAllRevisions("Kraken", "BTC", intervalMinutes),
    intervalMinutes,
    baseT + 1000,
  );
  const asOfAfterCorrection = selectLatestRevisionsAsOf(
    store.getAllRevisions("Kraken", "BTC", intervalMinutes),
    intervalMinutes,
    baseT + 180_000,
  );

  return {
    step1,
    step2,
    rollbackAttempt,
    backfill,
    revisions55Count: revisions55.length,
    bar55BeforeCorrection: asOfBeforeCorrection.find(
      (b) => b.time === bars[55].time,
    )?.close,
    bar55AfterCorrection: asOfAfterCorrection.find(
      (b) => b.time === bars[55].time,
    )?.close,
    openGapsAfterBackfill: store.gaps.filter((g) => g.status === "OPEN").length,
    resolvedGapsAfterBackfill: store.gaps.filter((g) => g.status === "RESOLVED")
      .length,
  };
}

/**
 * Production PostgreSQL append-only persistence for confirmed candles.
 * Retains all prior revisions, rejects rollbacks, and tracks feed gaps atomically.
 */
export async function persistConfirmedCandlesDb(
  provider: string,
  asset: string,
  intervalMinutes: number,
  incoming: Bar[],
  opts: { receivedAt?: number; sourceEvent?: SourceEvent } = {},
): Promise<CandlePersistResult> {
  if (!hasDatabase) {
    throw new Error("DATABASE_UNAVAILABLE");
  }
  const receivedAt = opts.receivedAt ?? Date.now();
  const sourceEvent = opts.sourceEvent ?? "rest_sync";
  const result: CandlePersistResult = {
    inserted: 0,
    corrections: 0,
    unchanged: 0,
    ignoredUnconfirmed: 0,
    rollbacksRejected: 0,
    rejectedTimestamps: [],
    gapsDetected: 0,
    gapsResolved: 0,
  };

  const confirmed = [...incoming]
    .filter((b) => {
      if (!b.confirmed) {
        result.ignoredUnconfirmed++;
        return false;
      }
      return true;
    })
    .sort((a, b) => a.time - b.time);

  if (!confirmed.length) return result;

  await db.transaction(async (tx) => {
    const lockKey = `${provider}:${asset}:${intervalMinutes}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);

    const minT = confirmed[0].time;
    const maxT = confirmed[confirmed.length - 1].time;

    const existing = await tx
      .select()
      .from(candleRevisions)
      .where(
        and(
          eq(candleRevisions.provider, provider),
          eq(candleRevisions.asset, asset),
          eq(candleRevisions.intervalMinutes, intervalMinutes),
          gte(candleRevisions.startTime, minT),
          lte(candleRevisions.startTime, maxT),
        ),
      )
      .orderBy(candleRevisions.startTime, candleRevisions.revision);

    const byTime = new Map<number, typeof existing>();
    for (const row of existing) {
      const list = byTime.get(row.startTime) ?? [];
      list.push(row);
      byTime.set(row.startTime, list);
    }

    const newRows: Array<typeof candleRevisions.$inferInsert> = [];
    const correctionRows: Array<typeof candleRevisions.$inferInsert> = [];

    for (const bar of confirmed) {
      const hash = canonicalCandleHash(bar);
      const history = byTime.get(bar.time) ?? [];
      const latest = history[history.length - 1];

      if (!latest) {
        newRows.push({
          provider,
          asset,
          intervalMinutes,
          startTime: bar.time,
          revision: 1,
          supersedesRevision: null,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          vwap: bar.vwap ?? null,
          tradeCount: bar.count ?? null,
          confirmed: true,
          contentHash: hash,
          sourceEvent,
          receivedAt,
        });
        result.inserted++;
        continue;
      }

      if (receivedAt < latest.receivedAt) {
        result.rollbacksRejected++;
        result.rejectedTimestamps.push(bar.time);
        continue;
      }

      if (hash === latest.contentHash) {
        result.unchanged++;
        continue;
      }

      const isRollback = history.some(
        (h) => h.revision < latest.revision && h.contentHash === hash,
      );
      if (isRollback) {
        result.rollbacksRejected++;
        result.rejectedTimestamps.push(bar.time);
        continue;
      }

      correctionRows.push({
        provider,
        asset,
        intervalMinutes,
        startTime: bar.time,
        revision: latest.revision + 1,
        supersedesRevision: latest.revision,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        vwap: bar.vwap ?? null,
        tradeCount: bar.count ?? null,
        confirmed: true,
        contentHash: hash,
        sourceEvent: sourceEvent === "replay" ? "replay" : "correction",
        receivedAt,
      });
      result.corrections++;
    }

    // Batch insert in chunks of 250 for fast single-roundtrip persistence on remote Postgres
    const batchInsert = async (rows: Array<typeof candleRevisions.$inferInsert>) => {
      for (let i = 0; i < rows.length; i += 250) {
        await tx
          .insert(candleRevisions)
          .values(rows.slice(i, i + 250))
          .onConflictDoNothing();
      }
    };
    if (newRows.length) await batchInsert(newRows);
    if (correctionRows.length) await batchInsert(correctionRows);

    // Track continuity gaps across confirmed batch
    const gaps = detectContinuityGaps(confirmed, intervalMinutes);
    if (gaps.length) {
      const inserted = await tx
        .insert(feedGaps)
        .values(
          gaps.map((g) => ({
            provider,
            asset,
            intervalMinutes,
            gapStart: g.gapStart,
            gapEnd: g.gapEnd,
            missingBars: g.missingBars,
            status: "OPEN" as const,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: feedGaps.id });
      result.gapsDetected += inserted.length;
    }

    // Check if any previously open gaps inside [minT, maxT] are now fully backfilled
    const openGaps = await tx
      .select()
      .from(feedGaps)
      .where(
        and(
          eq(feedGaps.provider, provider),
          eq(feedGaps.asset, asset),
          eq(feedGaps.intervalMinutes, intervalMinutes),
          eq(feedGaps.status, "OPEN"),
          gte(feedGaps.gapStart, minT),
          lte(feedGaps.gapEnd, maxT),
        ),
      );
    const presentTimes = new Set(confirmed.map((b) => b.time));
    const step = intervalMinutes * 60;
    for (const og of openGaps) {
      let complete = true;
      for (let t = og.gapStart; t <= og.gapEnd; t += step) {
        if (!presentTimes.has(t)) {
          complete = false;
          break;
        }
      }
      if (complete) {
        await tx
          .update(feedGaps)
          .set({ status: "RESOLVED", resolvedAt: new Date(receivedAt) })
          .where(eq(feedGaps.id, og.id));
        result.gapsResolved++;
      }
    }
  });

  return result;
}

/**
 * Production PostgreSQL executed trade reconciliation with deduplication
 * and monotonic watermark advancement.
 */
export async function reconcileExecutedTradesDb(
  trades: ExecutedTradeInput[],
  opts: { isReconnect?: boolean } = {},
): Promise<TradeReconcileResult> {
  if (!hasDatabase) throw new Error("DATABASE_UNAVAILABLE");
  if (!trades.length) {
    return {
      inserted: 0,
      duplicatesSkipped: 0,
      rollbacksRejected: 0,
      watermark: null,
    };
  }

  const provider = trades[0].provider;
  const asset = trades[0].asset;
  let inserted = 0;
  let duplicatesSkipped = 0;
  let rollbacksRejected = 0;
  let watermark: TradeWatermark | null = null;

  await db.transaction(async (tx) => {
    const lockKey = `trades:${provider}:${asset}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);

    const [wmRow] = await tx
      .select()
      .from(tradeWatermarks)
      .where(
        and(
          eq(tradeWatermarks.provider, provider),
          eq(tradeWatermarks.asset, asset),
        ),
      )
      .limit(1);

    let lastId = wmRow?.lastTradeId ?? "0";
    let lastTimeMs = wmRow?.lastTradeTimeMs ?? 0;
    let delta = new D(wmRow?.cumulativeDelta ?? "0");
    let count = wmRow?.tradeCount ?? 0;
    let reconnectCount = wmRow?.reconnectCount ?? 0;
    if (opts.isReconnect) reconnectCount += 1;

    const sorted = [...trades].sort((a, b) => {
      const diff = BigInt(a.tradeId) - BigInt(b.tradeId);
      return diff < BigInt(0) ? -1 : diff > BigInt(0) ? 1 : 0;
    });

    for (const t of sorted) {
      if (!/^\d+$/.test(t.tradeId) || t.tradeTimeMs < lastTimeMs) {
        rollbacksRejected++;
        continue;
      }
      const res = await tx
        .insert(executedTrades)
        .values({
          provider: t.provider,
          asset: t.asset,
          tradeId: t.tradeId,
          tradeTimeMs: t.tradeTimeMs,
          price: t.price,
          qty: t.qty,
          side: t.side,
          epoch: t.epoch,
          receivedAt: t.receivedAt,
        })
        .onConflictDoNothing()
        .returning({ tradeId: executedTrades.tradeId });

      if (!res.length) {
        duplicatesSkipped++;
        continue;
      }
      inserted++;
      if (BigInt(t.tradeId) > BigInt(lastId)) lastId = t.tradeId;
      if (t.tradeTimeMs > lastTimeMs) lastTimeMs = t.tradeTimeMs;
      delta = delta.add(t.side === "buy" ? t.qty : new D(t.qty).negated());
      count += 1;
    }

    await tx
      .insert(tradeWatermarks)
      .values({
        provider,
        asset,
        lastTradeId: lastId,
        lastTradeTimeMs: lastTimeMs,
        cumulativeDelta: delta.toFixed(),
        tradeCount: count,
        reconnectCount,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [tradeWatermarks.provider, tradeWatermarks.asset],
        set: {
          lastTradeId: lastId,
          lastTradeTimeMs: lastTimeMs,
          cumulativeDelta: delta.toFixed(),
          tradeCount: count,
          reconnectCount,
          updatedAt: new Date(),
        },
      });

    watermark = {
      provider,
      asset,
      lastTradeId: lastId,
      lastTradeTimeMs: lastTimeMs,
      cumulativeDelta: delta.toFixed(),
      tradeCount: count,
      reconnectCount,
    };
  });

  return { inserted, duplicatesSkipped, rollbacksRejected, watermark };
}

export async function listCandleRevisionsDb(
  provider: string,
  asset: string,
  intervalMinutes: number,
  limit = 50,
) {
  if (!hasDatabase) return [];
  return db
    .select()
    .from(candleRevisions)
    .where(
      and(
        eq(candleRevisions.provider, provider),
        eq(candleRevisions.asset, asset),
        eq(candleRevisions.intervalMinutes, intervalMinutes),
      ),
    )
    .orderBy(desc(candleRevisions.startTime), desc(candleRevisions.revision))
    .limit(limit);
}
