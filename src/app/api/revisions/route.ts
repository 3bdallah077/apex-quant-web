import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import { feedGaps } from "@/db/schema";
import { assets, frames } from "@/engine/core";
import { history } from "@/engine/providers";
import {
  listCandleRevisionsDb,
  persistConfirmedCandlesDb,
} from "@/engine/persistence";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!hasDatabase) {
    return Response.json(
      { revisions: [], gaps: [], database: "UNCONFIGURED" },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  const p = new URL(req.url).searchParams;
  const asset = assets.find((a) => a === p.get("asset")) ?? "BTC";
  const frame = Number(p.get("frame") ?? (asset === "XAU" ? 1440 : 60));
  if (!frames.includes(frame)) return new Response(null, { status: 400 });
  const provider = asset === "XAU" ? "Goldprice.dev" : "Kraken";

  const [revisions, gaps] = await Promise.all([
    listCandleRevisionsDb(provider, asset, frame, 50),
    db
      .select()
      .from(feedGaps)
      .where(
        and(
          eq(feedGaps.provider, provider),
          eq(feedGaps.asset, asset),
          eq(feedGaps.intervalMinutes, frame),
        ),
      )
      .orderBy(desc(feedGaps.detectedAt))
      .limit(30),
  ]);

  return Response.json(
    { provider, asset, frame, revisions, gaps },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: Request) {
  if (!hasDatabase) {
    return Response.json(
      { error: "DATABASE_UNAVAILABLE" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (
    !req.headers.get("content-type")?.startsWith("application/json") ||
    req.headers.get("sec-fetch-site") === "cross-site"
  ) {
    return new Response(null, { status: 403 });
  }
  try {
    const { asset, frame } = z
      .object({
        asset: z.enum(["BTC", "XAU", "EUR"]),
        frame: z.number().refine((f) => frames.includes(f)),
      })
      .parse(await req.json());
    if (asset === "XAU" && frame !== 1440) {
      return Response.json({ error: "DAILY_ONLY" }, { status: 400 });
    }
    const provider = asset === "XAU" ? "Goldprice.dev" : "Kraken";
    const { bars, gaps } = await history(asset, frame, { skipPersist: true });
    const result = await persistConfirmedCandlesDb(
      provider,
      asset,
      frame,
      bars,
      { sourceEvent: "rest_sync" },
    );
    return Response.json(
      { provider, asset, frame, detectedHistoryGaps: gaps, ...result },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "SYNC_FAILED" }, { status: 422 });
  }
}
