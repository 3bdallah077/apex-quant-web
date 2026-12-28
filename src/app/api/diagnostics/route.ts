import { desc, eq, sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import {
  alertRules,
  candleRevisions,
  chartDrawings,
  executedTrades,
  feedGaps,
  paper,
  runs,
  signalJournal,
  tradeWatermarks,
} from "@/db/schema";
import { getMarketSessions } from "@/engine/sessions";

export const dynamic = "force-dynamic";

export async function GET() {
  const sessions = getMarketSessions();
  const providers = {
    krakenPublicRest: true,
    krakenWebSocketV2: true,
    goldApiSpot: true,
    goldPriceDevHistory: true,
    twelveDataConfigured: Boolean(process.env.TWELVE_DATA_KEY),
    economicCalendarConfigured: false,
    brokerExecutionConfigured: false,
  };

  if (!hasDatabase) {
    return Response.json(
      {
        version: "0.2.0",
        database: "UNCONFIGURED",
        tables: null,
        openGaps: [],
        watermarks: [],
        latestRevisions: [],
        providers,
        sessions,
        decisionGate: "NO_TRADE",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const countOf = async (table: unknown) => {
      const [row] = await db
        .select({ c: sql<number>`count(*)::int` })
        .from(table as typeof runs);
      return row?.c ?? 0;
    };

    const [
      runsCount,
      paperCount,
      revisionsCount,
      gapsCount,
      tradesCount,
      journalCount,
      drawingsCount,
      alertsCount,
      openGaps,
      watermarks,
      latestRevisions,
    ] = await Promise.all([
      countOf(runs),
      countOf(paper),
      countOf(candleRevisions),
      countOf(feedGaps),
      countOf(executedTrades),
      countOf(signalJournal),
      countOf(chartDrawings),
      countOf(alertRules),
      db
        .select()
        .from(feedGaps)
        .where(eq(feedGaps.status, "OPEN"))
        .orderBy(desc(feedGaps.detectedAt))
        .limit(20),
      db.select().from(tradeWatermarks).limit(10),
      db
        .select({
          provider: candleRevisions.provider,
          asset: candleRevisions.asset,
          intervalMinutes: candleRevisions.intervalMinutes,
          startTime: candleRevisions.startTime,
          revision: candleRevisions.revision,
          sourceEvent: candleRevisions.sourceEvent,
          close: candleRevisions.close,
          receivedAt: candleRevisions.receivedAt,
        })
        .from(candleRevisions)
        .orderBy(desc(candleRevisions.createdAt))
        .limit(15),
    ]);

    return Response.json(
      {
        version: "0.2.0",
        database: "CONNECTED",
        tables: {
          researchRuns: runsCount,
          paperLedger: paperCount,
          candleRevisions: revisionsCount,
          feedGaps: gapsCount,
          executedTrades: tradesCount,
          signalJournal: journalCount,
          chartDrawings: drawingsCount,
          alertRules: alertsCount,
        },
        openGaps,
        watermarks,
        latestRevisions,
        providers,
        sessions,
        decisionGate: "NO_TRADE",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      {
        version: "0.2.0",
        database: "ERROR",
        providers,
        sessions,
        decisionGate: "NO_TRADE",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
