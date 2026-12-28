import { db, hasDatabase } from "@/db";
import { runs } from "@/db/schema";
import { eq, desc } from "drizzle-orm";
import { cookies } from "next/headers";
import { z } from "zod";
import { frames } from "@/engine/core";
import { history } from "@/engine/providers";
import { evaluate } from "@/engine/robustness";
import { STRATEGY_IDS } from "@/engine/strategies";

export async function GET() {
  if (!hasDatabase) {
    return Response.json([], { headers: { "Cache-Control": "private,no-store" } });
  }
  const owner = (await cookies()).get("research")?.value;
  return Response.json(
    owner && z.uuid().safeParse(owner).success
      ? await db
          .select({ id: runs.id, created: runs.created, report: runs.report })
          .from(runs)
          .where(eq(runs.owner, owner))
          .orderBy(desc(runs.created))
          .limit(20)
      : [],
    { headers: { "Cache-Control": "private,no-store" } },
  );
}

export async function POST(request: Request) {
  try {
    if (
      !request.headers.get("content-type")?.startsWith("application/json") ||
      request.headers.get("sec-fetch-site") === "cross-site"
    )
      return new Response(null, { status: 403 });
    const {
      asset,
      frame,
      cost,
      strategy,
      stopAtrMult,
      targetAtrMult,
      includeValidation,
    } = z
      .object({
        asset: z.enum(["BTC", "EUR"]),
        frame: z.number().refine((x) => frames.includes(x)),
        cost: z.number().int().min(1).max(500),
        strategy: z.enum(STRATEGY_IDS).default("EMA20x50-v1"),
        stopAtrMult: z.number().min(0.5).max(10).nullable().optional(),
        targetAtrMult: z.number().min(0.5).max(20).nullable().optional(),
        includeValidation: z.boolean().default(true),
      })
      .parse(await request.json());

    const { bars, gaps } = await history(asset, frame);
    if (gaps) throw Error();
    const report = {
      asset,
      ...evaluate(bars, frame, cost, strategy, {
        stopAtrMult: stopAtrMult ?? null,
        targetAtrMult: targetAtrMult ?? null,
        includeValidation,
      }),
    };

    if (hasDatabase) {
      const jar = await cookies(),
        old = jar.get("research")?.value;
      const owner =
        old && z.uuid().safeParse(old).success ? old : crypto.randomUUID();
      await db.insert(runs).values({ owner, report });
      jar.set("research", owner, {
        httpOnly: true,
        sameSite: "strict",
        secure: request.url.startsWith("https:"),
        maxAge: 2592000,
        path: "/api/backtests",
      });
    }

    return Response.json(report);
  } catch {
    return Response.json({ error: "RESEARCH_UNAVAILABLE" }, { status: 422 });
  }
}
