import type { Asset } from "@/engine/core";
import { market } from "@/engine/providers";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Target = { asset: Asset; frame: number };
const TARGETS: Target[] = [
  { asset: "BTC", frame: 1440 },
  { asset: "BTC", frame: 240 },
  { asset: "BTC", frame: 60 },
  { asset: "ETH", frame: 1440 },
  { asset: "ETH", frame: 240 },
  { asset: "XAU", frame: 1440 },
  { asset: "EUR", frame: 1440 },
  { asset: "EUR", frame: 240 },
  { asset: "EUR", frame: 60 },
  { asset: "XAU", frame: 240 },
  { asset: "XAU", frame: 60 },
  { asset: "BNB", frame: 1440 },
];

/** Where every number on screen comes from, with its freshness. */
export async function GET() {
  const rows = await Promise.all(
    TARGETS.map(async ({ asset, frame }) => {
      const started = Date.now();
      try {
        const m = await market(asset, frame, { skipPersist: true });
        const bars = m.bars ?? [];
        const first = bars[0]?.time;
        const last = bars.at(-1)?.time;
        return {
          asset,
          frame,
          source: m.source,
          bars: bars.length,
          firstBar: first ? new Date(first * 1000).toISOString() : null,
          lastBar: last ? new Date(last * 1000).toISOString() : null,
          lastClose: bars.at(-1)?.close ?? null,
          quoteAgeSec: m.q?.at ? Math.round((Date.now() - m.q.at) / 1000) : null,
          book: m.q?.book ? { bid: m.q.book.bid, ask: m.q.book.ask, bps: m.q.book.bps } : null,
          gaps: m.gaps,
          ms: Date.now() - started,
        };
      } catch (error) {
        return { asset, frame, error: error instanceof Error ? error.message.slice(0, 120) : "error", ms: Date.now() - started };
      }
    }),
  );
  return Response.json({ checkedAt: new Date().toISOString(), rows }, { headers: { "Cache-Control": "no-store" } });
}
