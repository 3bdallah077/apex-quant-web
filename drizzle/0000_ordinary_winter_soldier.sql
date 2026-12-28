CREATE TABLE "paper_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" uuid NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"fill" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" uuid NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"report" jsonb NOT NULL
);
