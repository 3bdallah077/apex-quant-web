/**
 * Stage 5 — macro factors for gold.
 *
 * Free factors only: dollar index (DX-Y.NYB) and the US 10-year yield (^TNX).
 * The FRED real-yield CSV and the Bybit funding history both refused us
 * (timeout / HTTP 403), so they are out of this round.
 *
 * 1) How gold actually relates to the dollar and to yields.
 * 2) Does a factor gate improve gold entries, in-sample and out-of-sample?
 */
import { readFileSync } from "node:fs";

type F = { time: number; close: number };
const FAC = JSON.parse(readFileSync("data/factors.json", "utf8")) as Record<string, F[]>;

const day = (t: number) => Math.floor(t / 86400);
const series = (rows: F[]) => {
  const m = new Map<number, number>();
  for (const r of rows) m.set(day(r.time), r.close);
  return m;
};
const gold = series(FAC.GOLD);
const dxy = series(FAC.DXY);
const tnx = series(FAC.US10Y);

const dates = [...gold.keys()].filter((d) => dxy.has(d) && tnx.has(d)).sort((a, b) => a - b);
const rets = (s: Map<number, number>) => {
  const out = new Map<number, number>();
  for (let i = 1; i < dates.length; i += 1) {
    const a = s.get(dates[i - 1])!;
    const b = s.get(dates[i])!;
    if (a > 0) out.set(dates[i], b / a - 1);
  }
  return out;
};
const corr = (x: Map<number, number>, y: Map<number, number>) => {
  const pairs: [number, number][] = [];
  for (const [k, v] of x) {
    const w = y.get(k);
    if (w !== undefined) pairs.push([v, w]);
  }
  const n = pairs.length;
  if (n < 20) return NaN;
  const mx = pairs.reduce((s, p) => s + p[0], 0) / n;
  const my = pairs.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [a, b] of pairs) {
    sxy += (a - mx) * (b - my);
    sxx += (a - mx) ** 2;
    syy += (b - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
};

const gRet = rets(gold);
const dRet = rets(dxy);
const tRet = rets(tnx);
console.log("=== المرحلة ٥: علاقة الذهب بالدولار والعائد (عوائد يومية، 5 سنين)");
console.log(`  الذهب ↔ الدولار: ${corr(gRet, dRet).toFixed(2)}`);
console.log(`  الذهب ↔ العائد 10 سنين: ${corr(gRet, tRet).toFixed(2)}`);
console.log(`  الدولار ↔ العائد: ${corr(dRet, tRet).toFixed(2)}`);

/* rolling 60-day correlations, to see if the relationship is stable */
const roll = (x: Map<number, number>, y: Map<number, number>, w: number) => {
  const keys = dates.filter((d) => x.has(d) && y.has(d));
  const out: number[] = [];
  for (let i = w; i <= keys.length; i += 1) {
    const xs = new Map<number, number>();
    const ys = new Map<number, number>();
    for (const k of keys.slice(i - w, i)) {
      xs.set(k, x.get(k)!);
      ys.set(k, y.get(k)!);
    }
    out.push(corr(xs, ys));
  }
  const ok = out.filter((v) => Number.isFinite(v));
  const avg = ok.reduce((a, b) => a + b, 0) / ok.length;
  return { avg, lo: Math.min(...ok), hi: Math.max(...ok) };
};
const r60d = roll(gRet, dRet, 60);
const r60t = roll(gRet, tRet, 60);
console.log(`  متحرك 60 يوم: الدولار متوسط ${r60d.avg.toFixed(2)} (من ${r60d.lo.toFixed(2)} لـ ${r60d.hi.toFixed(2)}) · العائد متوسط ${r60t.avg.toFixed(2)} (من ${r60t.lo.toFixed(2)} لـ ${r60t.hi.toFixed(2)})`);

/* gold turtle with factor gates */
const rows = FAC.GOLD;
const atr: number[] = (() => {
  const tr: number[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    tr.push(Math.max(rows[i].close, rows[i - 1].close) - Math.min(rows[i].close, rows[i - 1].close));
  }
  const n = 14;
  const a = 1 / n;
  let p = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  const o = [p];
  for (let i = n; i < tr.length; i += 1) {
    p = a * tr[i] + (1 - a) * p;
    o.push(p);
  }
  return o;
})();
// factors are close-only series, so a high/low proxy is not available: the stop
// and target use the ATR built from closes, which understates range slightly.
// calendar days are sparse (no weekends), so windows are counted in observations
const obsIndex = (s: Map<number, number>) => {
  const days = [...s.keys()].sort((a, b) => a - b);
  const idx = new Map<number, number>();
  days.forEach((d, i) => idx.set(d, i));
  return { days, idx };
};
const dxyObs = obsIndex(dxy);
const tnxObs = obsIndex(tnx);
const maAt = (s: Map<number, number>, o: { days: number[]; idx: Map<number, number> }, d: number, n: number) => {
  const i = o.idx.get(d);
  if (i === undefined || i < n - 1) return NaN;
  const arr = o.days.slice(i - n + 1, i + 1).map((k) => s.get(k)!);
  return arr.reduce((a, b) => a + b, 0) / arr.length;
};
const chgAt = (s: Map<number, number>, o: { days: number[]; idx: Map<number, number> }, d: number, n: number) => {
  const i = o.idx.get(d);
  if (i === undefined || i < n) return NaN;
  const a = s.get(o.days[i - n])!;
  const b = s.get(d)!;
  return a > 0 ? b / a - 1 : NaN;
};

type Tr = { t: number; net: number };
function sim(gate?: (side: "BUY" | "SELL", i: number) => boolean): Tr[] {
  const out: Tr[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number } | null = null;
  for (let i = 60; i < rows.length - 1; i += 1) {
    const r = rows[i];
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? r.close <= pos.stop : r.close >= pos.stop;
      const targetHit = long ? r.close >= pos.target : r.close <= pos.target;
      if (stopHit || targetHit) {
        const exit = stopHit ? pos.stop : pos.target;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        out.push({ t: pos.t, net: gross - (pos.entry * 2.5) / 10000 / pos.risk });
        pos = null;
      }
      continue;
    }
    const a = atr[i - 14];
    if (!Number.isFinite(a) || a <= 0) continue;
    const w = rows.slice(i - 55, i);
    const hi = Math.max(...w.map((x) => x.close));
    const lo = Math.min(...w.map((x) => x.close));
    const side: "BUY" | "SELL" | null = r.close > hi ? "BUY" : r.close < lo ? "SELL" : null;
    if (!side) continue;
    if (gate && !gate(side, i)) continue;
    const next = rows[i + 1];
    const entry = next.close;
    const risk = 2 * a;
    if (!(risk > 0)) continue;
    pos = {
      side,
      entry,
      risk,
      stop: side === "BUY" ? entry - risk : entry + risk,
      target: side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: next.time,
      idx: i + 1,
    };
  }
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const cutDay = dates[Math.floor(dates.length * 0.7)];
const cutTs = cutDay * 86400;

const variants: { id: string; gate?: (side: "BUY" | "SELL", i: number) => boolean }[] = [
  { id: "الأساس" },
  {
    id: "الدولار تحت/فوق MA50",
    gate: (side, i) => {
      const d = day(rows[i].time);
      const px = dxy.get(d);
      const ma = maAt(dxy, dxyObs, d, 50);
      if (!px || !Number.isFinite(ma)) return false;
      return side === "BUY" ? px < ma : px > ma;
    },
  },
  {
    id: "العائد نازل/طالع 20ي",
    gate: (side, i) => {
      const d = day(rows[i].time);
      const chg = chgAt(tnx, tnxObs, d, 20);
      if (!Number.isFinite(chg)) return false;
      return side === "BUY" ? chg < 0 : chg > 0;
    },
  },
  {
    id: "الاتنين",
    gate: (side, i) => {
      const d = day(rows[i].time);
      const px = dxy.get(d);
      const ma = maAt(dxy, dxyObs, d, 50);
      const chg = chgAt(tnx, tnxObs, d, 20);
      if (!px || !Number.isFinite(ma) || !Number.isFinite(chg)) return false;
      return side === "BUY" ? px < ma && chg < 0 : px > ma && chg > 0;
    },
  },
];

console.log("\n=== هل عامل ماكرو بيحسّن دخول الذهب؟ (تيرتل 55/20 على إغلاقات، تكلفة 2.5bps)");
for (const v of variants) {
  const ts = sim(v.gate);
  if (ts.length < 5) {
    console.log(`  ${v.id}: صفقات قليلة (${ts.length})`);
    continue;
  }
  const net = ts.map((t) => t.net);
  const is = ts.filter((t) => t.t < cutTs).map((t) => t.net);
  const oos = ts.filter((t) => t.t >= cutTs).map((t) => t.net);
  const t = net.length > 1 && sd(net) > 0 ? mean(net) / (sd(net) / Math.sqrt(net.length)) : 0;
  console.log(
    `  ${v.id.padEnd(20)} n=${String(net.length).padStart(3)} win=${((100 * net.filter((x) => x > 0).length) / net.length).toFixed(0)}% net=${mean(net).toFixed(3)}R t=${t.toFixed(2)} | تدريب ${mean(is).toFixed(3)}(${is.length}) اختبار ${mean(oos).toFixed(3)}(${oos.length})`,
  );
}
