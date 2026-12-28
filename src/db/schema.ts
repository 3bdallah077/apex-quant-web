import {
  pgTable,
  uuid,
  jsonb,
  timestamp,
  text,
  integer,
  bigint,
  boolean,
  uniqueIndex,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";

export const runs = pgTable("research_runs", {
  id: uuid().defaultRandom().primaryKey(),
  owner: uuid().notNull(),
  created: timestamp({ withTimezone: true }).defaultNow().notNull(),
  report: jsonb().notNull(),
});

export const paper = pgTable("paper_ledger", {
  id: uuid().defaultRandom().primaryKey(),
  owner: uuid().notNull(),
  created: timestamp({ withTimezone: true }).defaultNow().notNull(),
  fill: jsonb()
    .$type<{
      side: "BUY" | "SELL";
      qty: string;
      price: string;
      fee: string;
      cash: string;
      pnl: string | null;
    }>()
    .notNull(),
});

/**
 * Append-only confirmed candle revisions.
 * Keyed logically by (provider, asset, intervalMinutes, startTime, revision).
 * Prior versions are NEVER updated or deleted; rollbacks are strictly rejected.
 */
export const candleRevisions = pgTable(
  "candle_revisions",
  {
    id: uuid().defaultRandom().primaryKey(),
    provider: text().notNull(),
    asset: text().notNull(),
    intervalMinutes: integer("interval_minutes").notNull(),
    startTime: bigint("start_time", { mode: "number" }).notNull(),
    revision: integer().notNull(),
    supersedesRevision: integer("supersedes_revision"),
    open: text().notNull(),
    high: text().notNull(),
    low: text().notNull(),
    close: text().notNull(),
    volume: text(),
    vwap: text(),
    tradeCount: integer("trade_count"),
    confirmed: boolean().notNull().default(true),
    contentHash: text("content_hash").notNull(),
    sourceEvent: text("source_event").notNull(), // rest_sync | ws_close | correction | replay
    receivedAt: bigint("received_at", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("candle_revisions_key_uq").on(
      t.provider,
      t.asset,
      t.intervalMinutes,
      t.startTime,
      t.revision,
    ),
    index("candle_revisions_lookup_idx").on(
      t.provider,
      t.asset,
      t.intervalMinutes,
      t.startTime,
    ),
  ],
);

/**
 * Detected continuity gaps between confirmed bars.
 * Never synthetically filled — tracks open vs resolved gaps explicitly.
 */
export const feedGaps = pgTable(
  "feed_gaps",
  {
    id: uuid().defaultRandom().primaryKey(),
    provider: text().notNull(),
    asset: text().notNull(),
    intervalMinutes: integer("interval_minutes").notNull(),
    gapStart: bigint("gap_start", { mode: "number" }).notNull(),
    gapEnd: bigint("gap_end", { mode: "number" }).notNull(),
    missingBars: integer("missing_bars").notNull(),
    status: text().notNull().default("OPEN"), // OPEN | RESOLVED
    detectedAt: timestamp("detected_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("feed_gaps_range_uq").on(
      t.provider,
      t.asset,
      t.intervalMinutes,
      t.gapStart,
      t.gapEnd,
    ),
    index("feed_gaps_open_idx").on(t.provider, t.asset, t.intervalMinutes, t.status),
  ],
);

/**
 * Deduplicated executed market trades persisted across WebSocket reconnects/restarts.
 */
export const executedTrades = pgTable(
  "executed_trades",
  {
    provider: text().notNull(),
    asset: text().notNull(),
    tradeId: text("trade_id").notNull(), // exact decimal string integer (arbitrary length)
    tradeTimeMs: bigint("trade_time_ms", { mode: "number" }).notNull(),
    price: text().notNull(),
    qty: text().notNull(),
    side: text().notNull(), // buy | sell
    epoch: integer().notNull().default(0),
    receivedAt: bigint("received_at", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.asset, t.tradeId] }),
    index("executed_trades_time_idx").on(t.provider, t.asset, t.tradeTimeMs),
  ],
);

/**
 * Monotonic high-water mark per provider/asset for executed trade reconciliation.
 */
export const tradeWatermarks = pgTable(
  "trade_watermarks",
  {
    provider: text().notNull(),
    asset: text().notNull(),
    lastTradeId: text("last_trade_id").notNull(),
    lastTradeTimeMs: bigint("last_trade_time_ms", { mode: "number" }).notNull(),
    cumulativeDelta: text("cumulative_delta").notNull().default("0"),
    tradeCount: bigint("trade_count", { mode: "number" }).notNull().default(0),
    reconnectCount: integer("reconnect_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.asset] })],
);

/**
 * Immutable audit journal of decision-gate evaluations.
 */
export const signalJournal = pgTable(
  "signal_journal",
  {
    id: uuid().defaultRandom().primaryKey(),
    asset: text().notNull(),
    intervalMinutes: integer("interval_minutes").notNull(),
    decision: text().notNull(), // Always NO_TRADE until independently validated
    reasons: jsonb().$type<string[]>().notNull(),
    gates: jsonb()
      .$type<
        Array<{
          id: string;
          status: "PASS" | "FAIL" | "BLOCKED" | "SKIPPED";
          detail: string;
        }>
      >()
      .notNull(),
    evidenceHash: text("evidence_hash").notNull(),
    asOf: bigint("as_of", { mode: "number" }).notNull(),
    setup: jsonb().$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("signal_journal_asset_idx").on(t.asset, t.createdAt)],
);

/**
 * Persistent per-owner chart drawings (horizontal support/resistance lines & notes).
 */
export const chartDrawings = pgTable(
  "chart_drawings",
  {
    id: uuid().defaultRandom().primaryKey(),
    owner: uuid().notNull(),
    asset: text().notNull(),
    intervalMinutes: integer("interval_minutes").notNull(),
    kind: text().notNull().default("hline"), // hline
    price: text().notNull(),
    label: text().notNull().default(""),
    color: text().notNull().default("#38bdf8"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("chart_drawings_owner_idx").on(t.owner, t.asset, t.intervalMinutes),
  ],
);

/**
 * Persistent user-defined alert rules.
 */
export const alertRules = pgTable(
  "alert_rules",
  {
    id: uuid().defaultRandom().primaryKey(),
    owner: uuid().notNull(),
    asset: text().notNull(),
    metric: text().notNull(), // price_above | price_below | rsi_above | rsi_below | spread_bps_above
    threshold: text().notNull(),
    enabled: boolean().notNull().default(true),
    lastTriggeredAt: timestamp("last_triggered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("alert_rules_owner_idx").on(t.owner, t.asset)],
);

export const alertEvents = pgTable(
  "alert_events",
  {
    id: uuid().defaultRandom().primaryKey(),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => alertRules.id, { onDelete: "cascade" }),
    owner: uuid().notNull(),
    asset: text().notNull(),
    metric: text().notNull(),
    observed: text().notNull(),
    threshold: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("alert_events_owner_idx").on(t.owner, t.createdAt)],
);

/**
 * Optional licensed economic calendar events.
 * Remains honestly empty unless a verified provider feed is configured.
 */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: uuid().defaultRandom().primaryKey(),
    provider: text().notNull(),
    externalId: text("external_id").notNull(),
    currency: text().notNull(),
    title: text().notNull(),
    impact: text().notNull(), // LOW | MEDIUM | HIGH
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    actual: text(),
    forecast: text(),
    previous: text(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("calendar_events_ext_uq").on(t.provider, t.externalId),
    index("calendar_events_time_idx").on(t.scheduledAt),
  ],
);
