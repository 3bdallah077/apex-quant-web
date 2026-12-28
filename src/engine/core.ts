import Decimal from "decimal.js";
import { z } from "zod";
export const D = Decimal.clone({ precision: 64 });
export const frames = [1, 5, 15, 30, 60, 240, 1440, 10080];
export const labels = ["1m", "5m", "15m", "30m", "1H", "4H", "1D", "1W"];
export const assets = ["BTC", "XAU", "EUR", "ETH", "SOL", "BNB"] as const;
export type Asset = (typeof assets)[number];
export const price = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,16})?$/)
  .refine((v) => new D(v).gt(0));
export const candle = z
  .object({
    time: z.number().int().positive(),
    open: price,
    high: price,
    low: price,
    close: price,
    volume: z
      .string()
      .regex(/^\d+(\.\d+)?$/)
      .nullable(),
    confirmed: z.boolean(),
    vwap: z.string().optional(),
    count: z.number().int().nonnegative().optional(),
  })
  .refine(
    (c) =>
      D.max(c.open, c.close).lte(c.high) && D.min(c.open, c.close).gte(c.low),
  );
export type Bar = z.infer<typeof candle>;
export function validate(input: unknown[], frame: number, now = Date.now()) {
  const bars = z.array(candle).min(1).max(721).parse(input);
  let gaps = 0;
  bars.forEach((b, i) => {
    if (
      b.time * 1000 > now + 5000 ||
      b.time % 60 ||
      (!b.confirmed && i !== bars.length - 1)
    )
      throw Error("time");
    if (i) {
      const diff = b.time - bars[i - 1].time;
      if (diff <= 0 || diff % (frame * 60)) throw Error("order");
      gaps += diff / (frame * 60) - 1;
    }
  });
  return { bars, gaps };
}
export function spread(bid: string, ask: string) {
  const b = new D(price.parse(bid)),
    a = new D(price.parse(ask));
  if (a.lt(b)) throw Error("crossed");
  const s = a.minus(b),
    m = a.plus(b).div(2);
  return {
    bid,
    ask,
    spread: s.toFixed(),
    mid: m.toFixed(),
    bps: s.div(m).mul(10000).toFixed(4),
    percent: s.div(m).mul(100).toFixed(6),
  };
}
export function change(last: string, first: string) {
  return new D(price.parse(last))
    .div(price.parse(first))
    .minus(1)
    .mul(100)
    .toFixed(2);
}
export function size(fields: string[]) {
  const [equity, risk, entry, stop, tick, unit, step, cost] = fields.map(
    (v, i) => new D(i === 7 && v === "0" ? "0" : price.parse(v)),
  );
  if (
    risk.gt(2) ||
    !entry.mod(tick).eq(0) ||
    !stop.mod(tick).eq(0) ||
    entry.eq(stop)
  )
    throw Error("limits");
  const budget = equity.mul(risk).div(100),
    loss = entry.sub(stop).abs().mul(unit).add(cost),
    qty = budget.div(loss.mul(step)).floor().mul(step);
  if (qty.lt(step) || qty.mul(loss).gt(budget)) throw Error("quantity");
  return {
    qty: qty.toFixed(),
    loss: qty.mul(loss).toFixed(),
    budget: budget.toFixed(),
  };
}
