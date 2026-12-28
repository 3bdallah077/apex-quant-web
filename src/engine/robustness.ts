import { Bar, D, validate } from "./core";
import { runStrategy, StrategyId } from "./strategies";
import { validateStrategy } from "./validation";

export function importHistory(csv: string, frame: number) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header !== "time,open,high,low,close,volume" || lines.length > 721)
    throw Error("schema");
  const { bars, gaps } = validate(
    lines.map((line) => {
      const items = line.split(",");
      if (items.length !== 6) throw Error("fields");
      const [t, open, high, low, close, volume] = items;
      return {
        time: +t,
        open,
        high,
        low,
        close,
        volume: volume || null,
        confirmed: true,
      };
    }),
    frame,
  );
  if (gaps || bars.at(-1)!.time + frame * 60 > Date.now() / 1000)
    throw Error("continuity");
  return bars;
}

export function bootstrap(net: string[], seed = 37) {
  if (net.length < 30) return null;
  const values = net.map((x) => new D(x));
  const pick = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((values.length * seed) / 4294967296);
  };
  const outcomes = [],
    draws = [];
  for (let j = 0; j < 300; j++) {
    let x = new D(0),
      peak = x,
      dd = x,
      k = 0;
    for (let i = 0; i < values.length; i++) {
      if (i % 4 === 0) k = pick();
      x = x.plus(values[k++ % values.length]);
      peak = D.max(peak, x);
      dd = D.max(dd, peak.minus(x));
    }
    outcomes.push(x);
    draws.push(dd);
  }
  outcomes.sort((a, b) => a.cmp(b));
  draws.sort((a, b) => a.cmp(b));
  return {
    p05: outcomes[14].toFixed(),
    median: outcomes[149].toFixed(),
    p95: outcomes[284].toFixed(),
    dd95: draws[284].toFixed(),
  };
}

export function evaluate(
  bars: Bar[],
  frame: number,
  cost: number,
  strategy: StrategyId = "EMA20x50-v1",
  opts: {
    stopAtrMult?: number | null;
    targetAtrMult?: number | null;
    includeValidation?: boolean;
  } = {},
) {
  const run = runStrategy(bars, frame, cost, strategy, opts);
  const net = run.trades.map((r) => r.net);
  const stress =
    cost <= 250
      ? runStrategy(bars, frame, cost * 2, strategy, opts).net
      : null;
  const validation = opts.includeValidation
    ? validateStrategy(bars, frame, cost, strategy, opts)
    : null;
  return { ...run, stress, bootstrap: bootstrap(net), validation };
}
