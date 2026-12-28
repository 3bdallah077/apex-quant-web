import { cookies } from "next/headers";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, hasDatabase } from "@/db";
import { chartDrawings } from "@/db/schema";
import { assets, frames, price } from "@/engine/core";

const headers = { "Cache-Control": "no-store, private" };

async function getOwner() {
  const jar = await cookies();
  let owner = jar.get("drawings")?.value;
  if (!owner || !z.uuid().safeParse(owner).success) {
    owner = crypto.randomUUID();
    jar.set("drawings", owner, {
      httpOnly: true,
      sameSite: "strict",
      maxAge: 2592000,
      path: "/api/drawings",
      secure: process.env.NODE_ENV === "production",
    });
  }
  return owner;
}

export async function GET(req: Request) {
  if (!hasDatabase) return Response.json([], { headers });
  const p = new URL(req.url).searchParams;
  const asset = assets.find((a) => a === p.get("asset"));
  const frame = Number(p.get("frame"));
  if (!asset || !frames.includes(frame)) {
    return Response.json([], { headers });
  }
  const owner = await getOwner();
  const rows = await db
    .select()
    .from(chartDrawings)
    .where(
      and(
        eq(chartDrawings.owner, owner),
        eq(chartDrawings.asset, asset),
        eq(chartDrawings.intervalMinutes, frame),
      ),
    )
    .orderBy(desc(chartDrawings.createdAt))
    .limit(50);
  return Response.json(rows, { headers });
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
        frame: z.number().refine((f) => frames.includes(f)),
        price,
        label: z.string().max(48).default(""),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .default("#38bdf8"),
      })
      .parse(await req.json());
    const owner = await getOwner();
    const [row] = await db
      .insert(chartDrawings)
      .values({
        owner,
        asset: body.asset,
        intervalMinutes: body.frame,
        kind: "hline",
        price: body.price,
        label: body.label,
        color: body.color,
      })
      .returning();
    return Response.json(row, { status: 201, headers });
  } catch {
    return Response.json({ error: "INVALID_DRAWING" }, { status: 422, headers });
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
    .delete(chartDrawings)
    .where(and(eq(chartDrawings.id, id), eq(chartDrawings.owner, owner)));
  return Response.json({ ok: true }, { headers });
}
