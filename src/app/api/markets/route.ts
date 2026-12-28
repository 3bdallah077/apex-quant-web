import { assets, frames } from "@/engine/core";
import { overview, market } from "@/engine/providers";
import { analyze } from "@/engine/analysis";
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams,
    asset = assets.find((a) => a === p.get("asset")),
    frame = Number(p.get("frame"));
  const opts = { headers: { "Cache-Control": "no-store" } };
  if (!p.has("asset")) return Response.json(await overview(), opts);
  if (!asset || !frames.includes(frame) || (asset === "XAU" && frame !== 1440))
    return new Response(null, { status: 400 });
  const m = await market(asset, frame);
  return Response.json(
    p.has("analysis")
      ? {
          asset,
          frame,
          analysis: analyze(m.bars, frame),
          decision: m.decision,
          reasons: m.reasons,
          gaps: m.gaps,
        }
      : m,
    opts,
  );
}
