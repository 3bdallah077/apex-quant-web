import { ema, mean, sd, rsi } from "./analysis";
import { Bar } from "./core";
const last = (a: number[]) => a[a.length - 1];
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
export function wma(x: number[], n: number) {
  return x
    .slice(n - 1)
    .map(
      (_, i) =>
        (sum(x.slice(i, i + n).map((y, j) => y * (j + 1))) * 2) / (n * (n + 1)),
    );
}
function adx(a: Bar[], n: number) {
  const changes = a.slice(1).map((b, i) => {
    const h = +b.high - +a[i].high,
      l = +a[i].low - +b.low;
    return [
      h > l && h > 0 ? h : 0,
      l > h && l > 0 ? l : 0,
      Math.max(+b.high, +a[i].close) - Math.min(+b.low, +a[i].close),
    ];
  });
  const [plus, minus, tr] = [0, 1, 2].map((i) =>
    ema(
      changes.map((d) => d[i]),
      n,
      1 / n,
    ),
  );
  const dx = plus.map((p, i) =>
    p + minus[i] ? (100 * Math.abs(p - minus[i])) / (p + minus[i]) : 0,
  );
  return {
    "ADX 14": last(ema(dx, n, 1 / n)),
    "+DI": last(tr) ? (100 * last(plus)) / last(tr) : 0,
    "−DI": last(tr) ? (100 * last(minus)) / last(tr) : 0,
  };
}
export function technical(bars: Bar[]) {
  if (bars.length < 90) return null;
  const a = bars.slice(-120);
  const c = a.map((b) => +b.close),
    tail = a.slice(-20),
    x = last(c),
    v = c.slice(-20),
    h = Math.max(...tail.map((b) => +b.high)),
    l = Math.min(...tail.map((b) => +b.low));
  const e = ema(c, 20),
    e2 = ema(e, 20),
    e3 = ema(e2, 20);
  const half = wma(c, 10).slice(10),
    full = wma(c, 20),
    hull = wma(
      full.map((x, i) => 2 * half[i] - x),
      4,
    );
  const typical = tail.map((b) => (+b.high + +b.low + +b.close) / 3),
    avg = mean(typical),
    mad = mean(typical.map((y) => Math.abs(y - avg)));
  const mid = a.map((b) => (+b.high + +b.low) / 2);
  const oscillator = Array.from({ length: 14 }, (_, i) =>
    rsi(c.slice(0, c.length - 13 + i))!,
  );
  const min = Math.min(...oscillator),
    max = Math.max(...oscillator);
  const vol = tail.map((b) => Number(b.volume)),
    volume = sum(vol),
    supported = tail.every((b) => b.volume !== null) && volume > 0;
  const flows = tail.map((b, i) =>
    +b.high === +b.low
      ? 0
      : (vol[i] * (2 * +b.close - +b.high - +b.low)) / (+b.high - +b.low),
  );
  const quote =
    tail.every((b) => b.vwap) && supported
      ? sum(tail.map((b, i) => Number(b.vwap) * vol[i])) / volume
      : null;
  const prev = a.at(-2)!,
    pivot = (+prev.high + +prev.low + +prev.close) / 3;
  const move = c.slice(-20).map((x, i) => x - c[c.length - 21 + i]);
  const log = move.map((_, i) => Math.log(v[i] / c[c.length - 21 + i]));
  const sigma = sd(log),
    ret = mean(log),
    z = log.map((x) => (sigma ? (x - ret) / sigma : 0));
  const slope = sum(v.map((q, i) => (i - 9.5) * q)) / 665;
  return {
    ...adx(a, 14),
    "WMA 20": last(full),
    "HMA 20": last(hull),
    "DEMA 20": 2 * last(e) - last(e2),
    "TEMA 20": 3 * (last(e) - last(e2)) + last(e3),
    "EMA slope 1": last(e) - e.at(-2)!,
    "Stoch RSI %":
      max === min ? null : (100 * (last(oscillator) - min)) / (max - min),
    "Williams %R": h === l ? null : (-100 * (h - x)) / (h - l),
    "Momentum 10": x - c.at(-11)!,
    "Awesome oscillator": mean(mid.slice(-5)) - mean(mid.slice(-34)),
    "CCI 20": mad ? (last(typical) - avg) / (0.015 * mad) : null,
    "PPO %": 100 * (last(ema(c, 12)) / last(ema(c, 26)) - 1),
    "StdDev 20": sd(v),
    "BB width %": (400 * sd(v)) / mean(v),
    "BB %B": sd(v) ? 0.5 + (x - mean(v)) / (4 * sd(v)) : null,
    "VWAP 20": quote,
    "Volume MA 20": supported ? mean(vol) : null,
    "RVOL 20": supported ? last(vol) / mean(vol) : null,
    "CMF 20": supported ? sum(flows) / volume : null,
    Pivot: pivot,
    R1: 2 * pivot - +prev.low,
    S1: 2 * pivot - +prev.high,
    "Return %": 100 * (x / +prev.close - 1),
    "Log return": last(log),
    "Realized σ (20)": Math.sqrt(sum(log.map((x) => x * x))),
    Skewness: sigma ? mean(z.map((x) => x ** 3)) : null,
    "Excess kurtosis": sigma ? mean(z.map((x) => x ** 4)) - 3 : null,
    "Regression slope": slope,
    "Trend efficiency": sum(move.map(Math.abs))
      ? Math.abs(sum(move)) / sum(move.map(Math.abs))
      : null,
  };
}
export function structures(bars: Bar[], frame: number, asset: string) {
  const out = [];
  let high: number | undefined, low: number | undefined;
  for (let i = 4; i < bars.length; i++) {
    const p = bars[i - 2],
      b = bars[i],
      window = bars.slice(i - 4, i + 1).filter((x) => x !== p),
      detected = b.time + frame * 60;
    const event = (kind: string, lower: string, upper: string) => ({
      id: `${asset}:${frame}:${kind}:${detected}`,
      asset,
      frame,
      origin: p.time,
      detected,
      kind,
      lower,
      upper,
    });
    if (window.every((x) => +p.high > +x.high)) {
      out.push(
        event(
          high === undefined
            ? "Swing H"
            : +p.high > high
              ? "HH"
              : +p.high === high
                ? "EQH"
                : "LH",
          p.high,
          p.high,
        ),
      );
      high = +p.high;
    }
    if (window.every((x) => +p.low < +x.low)) {
      out.push(
        event(
          low === undefined
            ? "Swing L"
            : +p.low > low
              ? "HL"
              : +p.low === low
                ? "EQL"
                : "LL",
          p.low,
          p.low,
        ),
      );
      low = +p.low;
    }
    if (+b.low > +p.high) out.push(event("FVG ↑", p.high, b.low));
    if (+b.high < +p.low) out.push(event("FVG ↓", b.high, p.low));
  }
  return out;
}
