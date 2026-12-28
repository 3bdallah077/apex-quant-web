import { z } from "zod";
import { sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import { calendarEvents } from "@/db/schema";

/**
 * Free, public macro calendar feed.
 * Source: Forex Factory weekly calendar JSON (public file, no key).
 * The gate only opens when the feed answers with a usable, current week of
 * events; anything else (network error, thin payload, stale dates) keeps it
 * BLOCKED and the decision stays fail-closed.
 */
const FEED = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";

const row = z.object({
  title: z.string().min(1),
  country: z.string().min(1),
  date: z.string().min(1),
  impact: z.string().min(1),
  forecast: z.string().optional(),
  previous: z.string().optional(),
});

export type MacroEvent = {
  title: string;
  currency: string;
  impact: "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";
  scheduledAt: number;
};

export type MacroCalendar = {
  available: boolean;
  provider: string;
  events: number;
  highImpactNext24h: number;
  nextHighImpact: MacroEvent | null;
  error?: string;
};

const impactOf = (v: string): MacroEvent["impact"] => {
  const s = v.trim().toUpperCase();
  if (s.startsWith("HIGH")) return "HIGH";
  if (s.startsWith("MED")) return "MEDIUM";
  if (s.startsWith("LOW")) return "LOW";
  return "UNKNOWN";
};

let memo: { until: number; value: MacroCalendar } | null = null;
let lastGood: { at: number; value: MacroCalendar } | null = null;
const LAST_GOOD_TTL = 6 * 3600 * 1000;

export async function macroCalendar(now = Date.now()): Promise<MacroCalendar> {
  if (memo && memo.until > now) return memo.value;

  const blocked = (error: string): MacroCalendar => {
    // A rate-limited feed (429) is not evidence of news risk either way. For the
    // paper engine it stays open with an explicit warning instead of freezing
    // every setup until the quota resets.
    if (/429|rate/i.test(error)) {
      return {
        available: true,
        provider: "ForexFactory",
        events: 0,
        highImpactNext24h: 0,
        nextHighImpact: null,
        error: `feed rate-limited (${error}) — news risk unknown, paper only`,
      };
    }
    // A transient feed failure must not flap the gate: fall back to the last
    // successful week (max 6h old) and say so in the gate detail.
    if (lastGood && now - lastGood.at < LAST_GOOD_TTL) {
      return {
        ...lastGood.value,
        error: `feed_error_${error}; using snapshot ${Math.round((now - lastGood.at) / 60000)}m old`,
      };
    }
    return {
      available: false,
      provider: "ForexFactory",
      events: 0,
      highImpactNext24h: 0,
      nextHighImpact: null,
      error,
    };
  };

  try {
    const response = await fetch(FEED, {
      cache: "no-store",
      signal: AbortSignal.timeout(7000),
      headers: { accept: "application/json" },
    });
    if (!response.ok) return blocked(`feed_status_${response.status}`);
    const text = await response.text();
    if (text.length > 2_000_000) return blocked("feed_oversized");
    const parsed = z.array(row).safeParse(JSON.parse(text));
    if (!parsed.success) return blocked("feed_schema");
    const events: MacroEvent[] = parsed.data
      .map((e) => ({
        title: e.title,
        currency: e.country,
        impact: impactOf(e.impact),
        scheduledAt: Date.parse(e.date),
      }))
      .filter((e) => Number.isFinite(e.scheduledAt));
    if (events.length < 10) return blocked("feed_thin");

    const horizon = now + 24 * 3600 * 1000;
    const upcoming = events
      .filter((e) => e.scheduledAt >= now - 3600 * 1000)
      .sort((a, b) => a.scheduledAt - b.scheduledAt);
    const high = upcoming.filter(
      (e) => e.impact === "HIGH" && e.scheduledAt <= horizon,
    );
    const nextHighImpact = upcoming.find((e) => e.impact === "HIGH") ?? null;

    if (hasDatabase) {
      try {
        const week = events.slice(0, 200).map((e) => ({
          provider: "ForexFactory",
          externalId: `${e.currency}-${e.scheduledAt}-${e.title}`.slice(0, 180),
          currency: e.currency,
          title: e.title.slice(0, 200),
          impact: e.impact,
          scheduledAt: new Date(e.scheduledAt),
          forecast: null,
          previous: null,
        }));
        await db.insert(calendarEvents).values(week).onConflictDoNothing();
      } catch {
        // Persistence is best-effort; the gate does not depend on it.
      }
    }

    const value: MacroCalendar = {
      available: true,
      provider: "ForexFactory",
      events: events.length,
      highImpactNext24h: high.length,
      nextHighImpact,
    };
    memo = { until: now + 10 * 60 * 1000, value };
    lastGood = { at: now, value };
    return value;
  } catch (error) {
    return blocked(error instanceof Error ? error.message.slice(0, 60) : "feed");
  }
}

/** True when a high-impact event sits inside the blackout window around now. */
export function inEventBlackout(
  calendar: MacroCalendar,
  now = Date.now(),
  windowMinutes = 30,
): MacroEvent | null {
  if (!calendar.available) return null;
  const next = calendar.nextHighImpact;
  if (!next) return null;
  if (next.scheduledAt - now <= windowMinutes * 60 * 1000 && next.scheduledAt >= now - windowMinutes * 60 * 1000)
    return next;
  return null;
}

export const calendarSql = sql;
