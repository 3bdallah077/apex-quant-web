import { cookies } from "next/headers";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, hasDatabase } from "@/db";
import { alertEvents, alertRules } from "@/db/schema";
import { price } from "@/engine/core";

const headers = { "Cache-Control": "no-store, private" };

async function getOwner() {
  const jar = await cookies();
  let owner = jar.get("alerts")?.value;
  if (!owner || !z.uuid().safeParse(owner).success) {
    owner = crypto.randomUUID();
    jar.set("alerts", owner, {
      httpOnly: true,
      sameSite: "strict",
      maxAge: 2592000,
      path: "/api/alerts",
      secure: process.env.NODE_ENV === "production",
    });
  }
  return owner;
}

export async function GET() {
  if (!hasDatabase) {
    return Response.json({ rules: [], events: [] }, { headers });
  }
  const owner = await getOwner();
  const [rules, events] = await Promise.all([
    db
      .select()
      .from(alertRules)
      .where(eq(alertRules.owner, owner))
      .orderBy(desc(alertRules.createdAt))
      .limit(50),
    db
      .select()
      .from(alertEvents)
      .where(eq(alertEvents.owner, owner))
      .orderBy(desc(alertEvents.createdAt))
      .limit(50),
  ]);
  return Response.json({ rules, events }, { headers });
}

export async function POST(req: Request) {
  if (!hasDatabase) {
    return Response.json(
      { error: "DATABASE_UNAVAILABLE" },
      { status: 503, headers },
    );
  }
  if (
    !req.headers.get("content-type")?.startsWith("application/json") ||
    req.headers.get("sec-fetch-site") === "cross-site"
  ) {
    return new Response(null, { status: 403 });
  }
  try {
    const body = z
      .object({
        asset: z.enum(["BTC", "XAU", "EUR"]),
        metric: z.enum([
          "price_above",
          "price_below",
          "rsi_above",
          "rsi_below",
          "spread_bps_above",
        ]),
        threshold: price,
      })
      .parse(await req.json());
    const owner = await getOwner();
    const [rule] = await db
      .insert(alertRules)
      .values({ owner, ...body, enabled: true })
      .returning();
    return Response.json(rule, { status: 201, headers });
  } catch {
    return Response.json({ error: "INVALID_ALERT" }, { status: 422, headers });
  }
}

export async function DELETE(req: Request) {
  if (!hasDatabase) {
    return Response.json(
      { error: "DATABASE_UNAVAILABLE" },
      { status: 503, headers },
    );
  }
  if (req.headers.get("sec-fetch-site") === "cross-site") {
    return new Response(null, { status: 403 });
  }
  const id = new URL(req.url).searchParams.get("id");
  if (!id || !z.uuid().safeParse(id).success) {
    return Response.json({ error: "INVALID_ID" }, { status: 400, headers });
  }
  const owner = await getOwner();
  await db
    .delete(alertRules)
    .where(and(eq(alertRules.id, id), eq(alertRules.owner, owner)));
  return Response.json({ ok: true }, { headers });
}
