import { Bar, D } from "./core";
import { ema } from "./analysis";
export function simulate(input: Bar[], frame: number, costBps: number) {
  const bars = input.filter((b) => b.confirmed);
  if (
    bars.length < 100 ||
    bars.some((b, i) => i && b.time - bars[i - 1].time !== frame * 60) ||
    !Number.isInteger(costBps) ||
    costBps < 1 ||
    costBps > 500
  )
    throw Error("invalid history or costs");
  const v = bars.map((b) => +b.close),
    fast = ema(v, 20).slice(30),
    slow = ema(v, 50);
  const rate = new D(costBps).div(10000);
  let entry: null | { at: number; fill: InstanceType<typeof D> } = null;
  let equity = new D(0),
    peak = new D(0),
    drawdown = new D(0),
    wins = 0;
  const trades = [];
  for (let i = 51; i < bars.length; i++) {
    const j = i - 50,
      open = new D(bars[i].open);
    if (bars[i].count === 0) continue;
    if (!entry && fast[j] > slow[j] && fast[j - 1] <= slow[j - 1])
      entry = { at: bars[i].time, fill: open.mul(rate.add(1)) };
    else if (entry && fast[j] < slow[j]) {
      const exit = open.mul(new D(1).sub(rate)),
        net = exit.minus(entry.fill);
      equity = equity.add(net);
      peak = D.max(peak, equity);
      drawdown = D.max(drawdown, peak.sub(equity));
      if (net.gt(0)) wins++;
      trades.push({
        entered: entry.at,
        exited: bars[i].time,
        buy: entry.fill.toFixed(),
        sell: exit.toFixed(),
        net: net.toFixed(),
      });
      entry = null;
    }
  }
  return {
    status: "INSUFFICIENT_VALIDATION",
    strategy: "EMA20x50-v1",
    frame,
    costBps,
    from: bars[0].time,
    to: bars.at(-1)!.time,
    count: bars.length,
    trades,
    wins,
    drawdown: drawdown.toFixed(),
    net: equity.toFixed(),
    openExcluded: entry !== null,
  };
}
