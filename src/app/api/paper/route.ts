import { cookies } from "next/headers";
import { z } from "zod";
import { parse } from "lossless-json";
import { desc, eq, sql } from "drizzle-orm";
import { db, hasDatabase } from "@/db";
import { paper } from "@/db/schema";
import { D, price, spread } from "@/engine/core";
import { kraken } from "@/engine/providers";

const headers = { "Cache-Control": "no-store, private" };

async function session() {
  const jar = await cookies();
  let owner = jar.get("paper")?.value;
  if (!owner || !z.uuid().safeParse(owner).success) {
    owner = crypto.randomUUID();
    jar.set("paper", owner, {
      httpOnly: true,
      sameSite: "strict",
      maxAge: 2592000,
      path: "/api/paper",
      secure: process.env.NODE_ENV === "production",
    });
  }
  return owner;
}

export async function GET() {
  if (!hasDatabase) {
    return Response.json(
      { error: "DATABASE_UNAVAILABLE" },
      { status: 503, headers },
    );
  }
  const owner = await session();
  return Response.json(
    await db
      .select({ id: paper.id, created: paper.created, fill: paper.fill })
      .from(paper)
      .where(eq(paper.owner, owner))
      .orderBy(desc(paper.created)),
    { headers },
  );
}

const level = z.tuple([price, price, z.string().regex(/^\d+$/)]);

async function snapshot() {
  const result = await fetch(
    "https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=10",
    { cache: "no-store", signal: AbortSignal.timeout(3000) },
  );
  if (
    !result.ok ||
    !(Math.abs(Date.parse(result.headers.get("date") || "") - Date.now()) < 5000)
  )
    throw Error();
  const rawText = await result.text();
  if (rawText.length > 500_000) throw Error();
  const parsed = parse(rawText, null, (v) => v) as unknown;
  return z
    .object({
      error: z.array(z.string()).length(0),
      result: z.object({
        XXBTZUSD: z.object({
          asks: z.array(level).min(1),
          bids: z.array(level).min(1),
        }),
      }),
    })
    .parse(parsed).result.XXBTZUSD;
}

export async function POST(req: Request) {
  if (!hasDatabase) {
    return Response.json(
      { error: "DATABASE_UNAVAILABLE" },
      { status: 503, headers },
    );
  }
  let reason = "INPUT";
  try {
    if (
      req.headers.get("sec-fetch-site") === "cross-site" ||
      !req.headers.get("content-type")?.startsWith("application/json")
    )
      throw Error();
    const owner = await session();
    const { side, qty, previous } = z
      .object({
        side: z.enum(["BUY", "SELL"]),
        qty: price,
        previous: z.uuid().nullable(),
      })
      .parse(await req.json());
    reason = "PROVIDER";
    const amount = new D(qty);
    const start = Date.now();
    const [book, system, pair] = await Promise.all([
      snapshot(),
      kraken("SystemStatus"),
      kraken("AssetPairs", "XBTUSD"),
    ]);
    const meta = z
      .object({
        status: z.literal("online"),
        ordermin: price,
        costmin: price,
        tick_size: price,
        lot_decimals: z.string(),
      })
      .parse(pair.XXBTZUSD);
    reason = "CONTRACT";
    if (
      system.status !== "online" ||
      !(Math.abs(Date.parse(String(system.timestamp)) - Date.now()) < 30000) ||
      amount.lt(meta.ordermin) ||
      amount.dp() > +meta.lot_decimals
    )
      throw Error();
    reason = "DEPTH";
    const info = spread(book.bids[0][0], book.asks[0][0]);
    const buy = side === "BUY";
    const [px, volume, stamp] = (buy ? book.asks : book.bids)[0];
    const total = amount.mul(px),
      fee = total.mul("0.004");
    if (
      amount.gt(volume) ||
      total.lt(meta.costmin) ||
      new D(px).mod(meta.tick_size).gt(0) ||
      +info.bps > 20 ||
      Math.abs(Date.now() - Number(stamp) * 1000) > 15000
    )
      throw Error();
    reason = "ACCOUNT";
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${owner}))`);
      const [row] = await tx
        .select()
        .from(paper)
        .where(eq(paper.owner, owner))
        .orderBy(desc(paper.created))
        .limit(1);
      const last = row?.fill;
      if (
        Date.now() - start > 5000 ||
        (row?.id ?? null) !== previous ||
        buy === (last?.side === "BUY") ||
        (!buy && last?.qty !== qty)
      )
        throw Error();
      const cash = new D(last?.cash ?? 10000)
        .plus(buy ? total.negated() : total)
        .sub(fee);
      if (cash.isNegative()) throw Error();
      const pnl = buy
        ? null
        : total.sub(fee).sub(amount.mul(last.price)).sub(last.fee).toFixed();
      await tx.insert(paper).values({
        owner,
        fill: {
          side,
          qty,
          price: px,
          fee: fee.toFixed(),
          cash: cash.toFixed(),
          pnl,
        },
      });
    });
    return GET();
  } catch {
    return Response.json({ error: reason }, { status: 422, headers });
  }
}
