import { Bar } from "./core";
export const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
export const sd = (v: number[]) =>
  Math.sqrt(mean(v.map((x) => (x - mean(v)) ** 2)));
export function ema(values: number[], n: number, alpha = 2 / (n + 1)) {
  if (n < 1 || values.length < n) return [];
  const out = [mean(values.slice(0, n))];
  for (let i = n; i < values.length; i++)
    out.push(alpha * values[i] + (1 - alpha) * out.at(-1)!);
  return out;
}
export function rsi(v: number[], n = 14) {
  if (v.length <= n) return null;
  const d = v.slice(1).map((x, i) => x - v[i]);
  const up = ema(
      d.map((x) => Math.max(0, x)),
      n,
      1 / n,
    ).at(-1)!,
    down = ema(
      d.map((x) => Math.max(0, -x)),
      n,
      1 / n,
    ).at(-1)!;
  return up + down ? (100 * up) / (up + down) : 50;
}
export function analyze(input: Bar[], frame: number, asOf = Infinity) {
  const bars = input.filter((b) => b.confirmed && b.time + frame * 60 <= asOf);
  // A hole in the calendar is not a break in the series. Weekends, exchange
  // holidays and provider outages leave gaps while the price history stays
  // continuous, so the window is never cut at a gap: cutting it there silently
  // reduced any daily series to a single bar and returned no analysis at all.
  // A gap longer than maxGapSeconds is reported as a warning instead, and the
  // history before it is kept.
  const maxGapSeconds = frame >= 1440 ? 10 * 86400 : Math.max(86400, 12 * frame * 60);
  const gaps: { at: number; hours: number }[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const gap = bars[i].time - bars[i - 1].time;
    if (gap > maxGapSeconds) gaps.push({ at: bars[i].time, hours: +(gap / 3600).toFixed(1) });
  }
  if (gaps.length) {
    const largest = Math.max(...gaps.map((g) => g.hours));
    console.warn(
      `[analyze] ${gaps.length} time gap(s) over ${maxGapSeconds / 3600}h on frame ${frame}; largest ${largest}h. History kept, not truncated.`,
    );
  }
  const a = bars;
  if (a.length < 50) return null;
  const v = a.map((b) => +b.close),
    last = v.at(-1)!,
    recent = a.slice(-20),
    high = Math.max(...recent.map((b) => +b.high)),
    low = Math.min(...recent.map((b) => +b.low));
  const fast = ema(v, 20).at(-1)!,
    slow = ema(v, 50).at(-1)!,
    strength = rsi(v)!;
  // True range uses the previous close (spec §1): max(H, C[i-1]) - min(L, C[i-1]).
  const ranges = a
      .slice(1)
      .map((b, i) => Math.max(+b.high, v[i]) - Math.min(+b.low, v[i])),
    atr = ema(ranges, 14, 1 / 14).at(-1)!;
  const trend =
    fast > slow && last > fast ? 1 : fast < slow && last < fast ? -1 : 0;
  const avg = mean(v.slice(-20)),
    sigma = sd(v.slice(-20)),
    returns = v
      .slice(-21)
      .slice(1)
      .map((x, i) => Math.log(x / v[v.length - 21 + i]));
  const ema12 = ema(v, 12).slice(14);
  const macd = ema(v, 26).map((x, i) => ema12[i] - x);
  const prev = a.slice(-21, -1),
    top = Math.max(...prev.map((x) => +x.high)),
    bottom = Math.min(...prev.map((x) => +x.low)),
    b = a.at(-1)!,
    p = a.at(-2)!;
  const structure =
    last > top
      ? "break up"
      : last < bottom
        ? "break down"
        : +b.high > top
          ? "upper sweep"
          : +b.low < bottom
            ? "lower sweep"
            : "range";
  const pattern =
    +b.high < +p.high && +b.low > +p.low
      ? "inside"
      : +b.high > +p.high && +b.low < +p.low
        ? "outside"
        : Math.abs(last - +b.open) < 0.1 * (+b.high - +b.low)
          ? "doji"
          : "—";
  return {
    asOf: b.time + frame * 60,
    count: a.length,
    gaps: gaps.length,
    largestGapHours: gaps.length ? Math.max(...gaps.map((g) => g.hours)) : 0,
    trend,
    high,
    low,
    fast,
    slow,
    rsi: strength,
    atr,
    atrPct: (100 * atr) / last,
    macd: macd.at(-1)!,
    signal: ema(macd, 9).at(-1)!,
    avg,
    upper: avg + 2 * sigma,
    lower: avg - 2 * sigma,
    z: sigma ? (last - avg) / sigma : null,
    volatility: sd(returns) * 100,
    structure,
    pattern,
    regime: Math.abs(fast - slow) > atr && trend ? trend : 0,
    stoch: high > low ? (100 * (last - low)) / (high - low) : null,
    roc: 100 * (last / v.at(-11)! - 1),
    obv: a.every((b) => b.volume !== null)
      ? a
          .slice(1)
          .reduce(
            (s, b, i) => s + Math.sign(+b.close - v[i]) * Number(b.volume),
            0,
          )
      : null,
  };
}
