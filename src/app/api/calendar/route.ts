import { asc, gte } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import { calendarEvents } from "@/db/schema";
import { getMarketSessions } from "@/engine/sessions";

export const dynamic = "force-dynamic";

export async function GET() {
  const sessions = getMarketSessions();
  let events: Array<typeof calendarEvents.$inferSelect> = [];
  if (hasDatabase) {
    try {
      const yesterday = new Date(Date.now() - 86_400_000);
      events = await db
        .select()
        .from(calendarEvents)
        .where(gte(calendarEvents.scheduledAt, yesterday))
        .orderBy(asc(calendarEvents.scheduledAt))
        .limit(50);
    } catch {
      events = [];
    }
  }
  return Response.json(
    {
      providerStatus: events.length ? "STORED_EVENTS" : "UNAVAILABLE",
      note: "No verified external macro calendar feed is configured. Absence of events does not imply zero news risk.",
      sessions,
      events,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
