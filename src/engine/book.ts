import { crc32 } from "node:zlib";
import { D, price } from "./core";
type Level = { price: string; qty: string };
type Book = { asks: Level[]; bids: Level[] };
export function reconcile(
  previous: Book | null,
  delta: Partial<Book>,
  checksum: number,
) {
  function apply(side: keyof Book) {
    const rows = new Map<string, Level>();
    for (const row of [...(previous?.[side] ?? []), ...(delta[side] ?? [])]) {
      const key = new D(price.parse(row.price)).toFixed();
      if (!/^\d+(\.\d+)?$/.test(row.qty)) throw Error("qty");
      if (new D(row.qty).eq(0)) rows.delete(key);
      else rows.set(key, row);
    }
    return Array.from(rows.values())
      .sort((a, b) => new D(a.price).cmp(b.price) * (side === "asks" ? 1 : -1))
      .slice(0, 10);
  }
  const asks = apply("asks"),
    bids = apply("bids");
  if (!asks.length || !bids.length || new D(asks[0].price).lte(bids[0].price))
    throw Error("invalid");
  const strip = (x: string) => x.replace(".", "").replace(/^0+/, "");
  if (
    crc32(
      [...asks, ...bids].map((r) => strip(r.price) + strip(r.qty)).join(""),
    ) !== checksum
  )
    throw Error("checksum");
  return { asks, bids };
}
export function depthMetrics(book: Book) {
  const sum = (rows: Level[]) => rows.reduce((v, x) => v.add(x.qty), new D(0)),
    bid = sum(book.bids),
    ask = sum(book.asks),
    b = book.bids[0],
    a = book.asks[0];
  return {
    bid: b.price,
    ask: a.price,
    bidDepth: bid.toFixed(),
    askDepth: ask.toFixed(),
    imbalance: bid.sub(ask).div(bid.add(ask)).mul(100).toFixed(2),
    microprice: new D(a.price)
      .mul(b.qty)
      .add(new D(b.price).mul(a.qty))
      .div(new D(a.qty).add(b.qty))
      .toFixed(5),
  };
}
