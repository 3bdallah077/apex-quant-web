CREATE TABLE "alert_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" uuid NOT NULL,
	"owner" uuid NOT NULL,
	"asset" text NOT NULL,
	"metric" text NOT NULL,
	"observed" text NOT NULL,
	"threshold" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" uuid NOT NULL,
	"asset" text NOT NULL,
	"metric" text NOT NULL,
	"threshold" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_triggered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calendar_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"external_id" text NOT NULL,
	"currency" text NOT NULL,
	"title" text NOT NULL,
	"impact" text NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"actual" text,
	"forecast" text,
	"previous" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candle_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"asset" text NOT NULL,
	"interval_minutes" integer NOT NULL,
	"start_time" bigint NOT NULL,
	"revision" integer NOT NULL,
	"supersedes_revision" integer,
	"open" text NOT NULL,
	"high" text NOT NULL,
	"low" text NOT NULL,
	"close" text NOT NULL,
	"volume" text,
	"vwap" text,
	"trade_count" integer,
	"confirmed" boolean DEFAULT true NOT NULL,
	"content_hash" text NOT NULL,
	"source_event" text NOT NULL,
	"received_at" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chart_drawings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" uuid NOT NULL,
	"asset" text NOT NULL,
	"interval_minutes" integer NOT NULL,
	"kind" text DEFAULT 'hline' NOT NULL,
	"price" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"color" text DEFAULT '#38bdf8' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "executed_trades" (
	"provider" text NOT NULL,
	"asset" text NOT NULL,
	"trade_id" text NOT NULL,
	"trade_time_ms" bigint NOT NULL,
	"price" text NOT NULL,
	"qty" text NOT NULL,
	"side" text NOT NULL,
	"epoch" integer DEFAULT 0 NOT NULL,
	"received_at" bigint NOT NULL,
	CONSTRAINT "executed_trades_provider_asset_trade_id_pk" PRIMARY KEY("provider","asset","trade_id")
);
--> statement-breakpoint
CREATE TABLE "feed_gaps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"asset" text NOT NULL,
	"interval_minutes" integer NOT NULL,
	"gap_start" bigint NOT NULL,
	"gap_end" bigint NOT NULL,
	"missing_bars" integer NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "signal_journal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset" text NOT NULL,
	"interval_minutes" integer NOT NULL,
	"decision" text NOT NULL,
	"reasons" jsonb NOT NULL,
	"gates" jsonb NOT NULL,
	"evidence_hash" text NOT NULL,
	"as_of" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trade_watermarks" (
	"provider" text NOT NULL,
	"asset" text NOT NULL,
	"last_trade_id" text NOT NULL,
	"last_trade_time_ms" bigint NOT NULL,
	"cumulative_delta" text DEFAULT '0' NOT NULL,
	"trade_count" bigint DEFAULT 0 NOT NULL,
	"reconnect_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trade_watermarks_provider_asset_pk" PRIMARY KEY("provider","asset")
);
--> statement-breakpoint
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_rule_id_alert_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."alert_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_events_owner_idx" ON "alert_events" USING btree ("owner","created_at");--> statement-breakpoint
CREATE INDEX "alert_rules_owner_idx" ON "alert_rules" USING btree ("owner","asset");--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_events_ext_uq" ON "calendar_events" USING btree ("provider","external_id");--> statement-breakpoint
CREATE INDEX "calendar_events_time_idx" ON "calendar_events" USING btree ("scheduled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "candle_revisions_key_uq" ON "candle_revisions" USING btree ("provider","asset","interval_minutes","start_time","revision");--> statement-breakpoint
CREATE INDEX "candle_revisions_lookup_idx" ON "candle_revisions" USING btree ("provider","asset","interval_minutes","start_time");--> statement-breakpoint
CREATE INDEX "chart_drawings_owner_idx" ON "chart_drawings" USING btree ("owner","asset","interval_minutes");--> statement-breakpoint
CREATE INDEX "executed_trades_time_idx" ON "executed_trades" USING btree ("provider","asset","trade_time_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "feed_gaps_range_uq" ON "feed_gaps" USING btree ("provider","asset","interval_minutes","gap_start","gap_end");--> statement-breakpoint
CREATE INDEX "feed_gaps_open_idx" ON "feed_gaps" USING btree ("provider","asset","interval_minutes","status");--> statement-breakpoint
CREATE INDEX "signal_journal_asset_idx" ON "signal_journal" USING btree ("asset","created_at");