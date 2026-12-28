/**
 * Stage 6 — robustness of every candidate row.
 *   A. base trade series through the engine strategy objects (same path as the site)
 *   B. Monte Carlo bootstrap of the R distribution
 *   C. deflated Sharpe ratio (Bailey & Lopez de Prado) against the number of trials
 *   D. walk-forward: five sequential time folds
 *   E. parameter sensitivity: entry lookback, ATR stop multiple, target multiple
 */
import { readFileSync, writeFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, R[]>;
const U = JSON.parse(readFileSync("data/universe.json", "utf8")) as Record<string, R[]>;
const H = JSON.parse(readFileSync("data/universe-hourly.json", "utf8")) as Record<string, R[]>;

function aggregate(rows: R[], secs: number): R[] {
  const m = new Map<number, R>();
  for (const r of rows) {
    const k = Math.floor(r.time / secs) * secs;
    const cur = m.get(k);
    if (!cur) m.set(k, { ...r, time: k });
    else {
      cur.high = Math.max(cur.high, r.high);
      cur.low = Math.min(cur.low, r.low);
      cur.close = r.close;
    }
  }
  return [...m.values()].sort((a, b) => a.time - b.time);
}

const BPS: Record<string, number> = { BTC: 8, ETH: 8, XAU: 2.5, BNB: 8 };

function series(rows: R[], asset: string, frame: number, strategyId: string, exitChannel: boolean) {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy || rows.length < strategy.minBars + 30) return null;
  const base = rows[0].time;
  const bars = rows.map((r, i) => ({
    time: base + i * frame * 60,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
  const bps = BPS[asset] ?? 8;
  const out: { t: number; net: number }[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number } | null = null;
  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open, h = +b.high, l = +b.low, c = +b.close;
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? l <= pos.stop : h >= pos.stop;
      const targetHit = long ? h >= pos.target : l <= pos.target;
      let ruleExit = false;
      if (exitChannel && i >= 21) {
        const ch = bars.slice(i - 20, i);
        ruleExit = long ? c < Math.min(...ch.map((x) => +x.low)) : c > Math.max(...ch.map((x) => +x.high));
      }
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        if (stopHit) {
          const gapped = long ? o < pos.stop : o > pos.stop;
          exit = gapped ? o : pos.stop;
        } else if (ruleExit && !targetHit) exit = c;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        out.push({ t: pos.t, net: gross - (pos.entry * bps) / 10000 / pos.risk });
        pos = null;
        continue;
      }
      continue;
    }
    const plan = strategy.plan(bars.slice(Math.max(0, i + 1 - 400), i + 1), frame, { asset });
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0)) continue;
    pos = {
      side: plan.side,
      entry,
      risk,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: next.time,
    };
  }
  return out;
}

// ---------- stats helpers ----------
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) =>
  xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0;
const skewOf = (xs: number[]) => {
  const m = mean(xs), s = sd(xs);
  return s > 0 && xs.length > 2 ? xs.reduce((a, x) => a + ((x - m) / s) ** 3, 0) / xs.length : 0;
};
const kurtOf = (xs: number[]) => {
  const m = mean(xs), s = sd(xs);
  return s > 0 && xs.length > 3 ? xs.reduce((a, x) => a + ((x - m) / s) ** 4, 0) / xs.length : 3;
};
const maxDD = (xs: number[]) => {
  let eq = 0, peak = 0, dd = 0;
  for (const x of xs) { eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  return dd;
};
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const Phi = (z: number) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
};
function PhiInv(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p <= 0) return -8;
  if (p >= 1) return 8;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// ---------- generic parameterised donchian (for the sensitivity grid) ----------
function donchianSweep(rows: R[], asset: string, frame: number, entryN: number, exitN: number, atrMult: number, targetR: number) {
  const bps = BPS[asset] ?? 8;
  const tr: number[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i], p = rows[i - 1];
    tr.push(Math.max(r.high - r.low, Math.abs(r.high - p.close), Math.abs(r.low - p.close)));
  }
  const atr = (i: number) => {
    const s = Math.max(0, i - 14);
    return mean(tr.slice(s, i));
  };
  const out: number[] = [];
  let pos: { side: 1 | -1; entry: number; risk: number; stop: number; target: number } | null = null;
  for (let i = Math.max(entryN, 15) + 1; i < rows.length - 1; i += 1) {
    const r = rows[i];
    if (pos) {
      const long = pos.side === 1;
      const stopHit = long ? r.low <= pos.stop : r.high >= pos.stop;
      const targetHit = long ? r.high >= pos.target : r.low <= pos.target;
      const ch = rows.slice(i - exitN, i);
      const ruleExit = long ? r.close < Math.min(...ch.map((x) => x.low)) : r.close > Math.max(...ch.map((x) => x.high));
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        if (stopHit) {
          const gapped = long ? r.open < pos.stop : r.open > pos.stop;
          exit = gapped ? r.open : pos.stop;
        } else if (ruleExit && !targetHit) exit = r.close;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        out.push(gross - (pos.entry * bps) / 10000 / pos.risk);
        pos = null;
        continue;
      }
      continue;
    }
    const hi = Math.max(...rows.slice(i - entryN, i).map((x) => x.high));
    const lo = Math.min(...rows.slice(i - entryN, i).map((x) => x.low));
    const side: 1 | -1 | 0 = r.close > hi ? 1 : r.close < lo ? -1 : 0;
    if (!side) continue;
    const next = rows[i + 1];
    const a = atr(i);
    if (!(a > 0)) continue;
    const entry = next.open;
    const risk = atrMult * a;
    pos = {
      side,
      entry,
      risk,
      stop: side === 1 ? entry - risk : entry + risk,
      target: side === 1 ? entry + targetR * risk : entry - targetR * risk,
    };
  }
  return out;
}

// ---------- A: base series ----------
const plan = [
  { asset: "BTC", frame: 1440, id: "TURTLE55-v1", exit: true, rows: D["BTC:1d"] },
  { asset: "BTC", frame: 1440, id: "TURTLE55-2R-v1", exit: false, rows: D["BTC:1d"] },
  { asset: "ETH", frame: 1440, id: "TURTLE55-v1", exit: true, rows: D["ETH:1d"] },
  { asset: "XAU", frame: 1440, id: "TURTLE55-v1", exit: true, rows: D["XAU:1d"] },
  { asset: "XAU", frame: 1440, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: D["XAU:1d"] },
  { asset: "BTC", frame: 1440, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: D["BTC:1d"] },
  { asset: "ETH", frame: 1440, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: D["ETH:1d"] },
  { asset: "BNB", frame: 1440, id: "DONCHIAN20x10-v1", exit: false, rows: U["BNB-USD"] },
  { asset: "XAU", frame: 240, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: aggregate(H["GC=F"], 14400) },
  { asset: "XAU", frame: 60, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: H["GC=F"] },
];

type Row = {
  key: string; asset: string; frame: number; strategy: string; n: number; netR: number; sr: number;
  mc: { p5: number; p50: number; p95: number; pPositive: number; dd95: number; worstMean: number; bestMean: number };
  dsr: { dsr: number; sr0: number; trials: number; skew: number; kurt: number };
  folds: number[]; foldsPositive: number;
};
const rowsOut: Row[] = [];
const srPool: number[] = [];

for (const p of plan) {
  const s = series(p.rows, p.asset, p.frame, p.id, p.exit);
  if (!s || s.length < 10) { console.log("skip", p.asset, p.id, p.frame); continue; }
  const nets = s.map((x) => x.net);
  const n = nets.length;
  const m = mean(nets), sdev = sd(nets);
  const sr = sdev > 0 ? m / sdev : 0;
  srPool.push(sr);

  // B. Monte Carlo: bootstrap 10k samples of n trades (forward run of the same length)
  const rand = rng(20261228);
  const means: number[] = [];
  const dds: number[] = [];
  const RUNS = 10000;
  for (let k = 0; k < RUNS; k += 1) {
    let sum = 0;
    const sample: number[] = [];
    for (let j = 0; j < n; j += 1) {
      const v = nets[Math.floor(rand() * n)];
      sample.push(v);
      sum += v;
    }
    means.push(sum / n);
    if (k < 2000) dds.push(maxDD(sample));
  }
  means.sort((a, b) => a - b);
  dds.sort((a, b) => a - b);
  const q = (arr: number[], f: number) => arr[Math.min(arr.length - 1, Math.floor(arr.length * f))];
  const pPositive = means.filter((x) => x > 0).length / means.length;

  // D. walk-forward: five sequential folds
  const foldSize = Math.floor(n / 5);
  const folds: number[] = [];
  for (let f = 0; f < 5; f += 1) {
    const slice = nets.slice(f * foldSize, f === 4 ? n : (f + 1) * foldSize);
    folds.push(+mean(slice).toFixed(3));
  }

  rowsOut.push({
    key: `${p.asset}:${p.frame} ${p.id}`, asset: p.asset, frame: p.frame, strategy: p.id,
    n, netR: +m.toFixed(3), sr: +sr.toFixed(3),
    mc: { p5: +q(means, 0.05).toFixed(3), p50: +q(means, 0.5).toFixed(3), p95: +q(means, 0.95).toFixed(3), pPositive: +pPositive.toFixed(3), dd95: +q(dds, 0.95).toFixed(2), worstMean: +means[0].toFixed(3), bestMean: +means[means.length - 1].toFixed(3) },
    dsr: { dsr: 0, sr0: 0, trials: 0, skew: +skewOf(nets).toFixed(2), kurt: +kurtOf(nets).toFixed(2) },
    folds, foldsPositive: folds.filter((x) => x > 0).length,
  });
}

// ---------- E: sensitivity grid (also gives the trial variance for the DSR) ----------
const grid: { asset: string; frame: number; rows: R[] }[] = [
  { asset: "BTC", frame: 1440, rows: D["BTC:1d"] },
  { asset: "XAU", frame: 1440, rows: D["XAU:1d"] },
  { asset: "XAU", frame: 240, rows: aggregate(H["GC=F"], 14400) },
  { asset: "ETH", frame: 1440, rows: D["ETH:1d"] },
  { asset: "BNB", frame: 1440, rows: U["BNB-USD"] },
];
const sensOut: Record<string, unknown>[] = [];
const gridSR: number[] = [];
for (const g of grid) {
  const cells: { entryN: number; atrMult: number; targetR: number; n: number; netR: number; sr: number }[] = [];
  for (const entryN of [15, 20, 25, 30, 40, 55, 60]) {
    for (const atrMult of [1.5, 2, 2.5, 3]) {
      for (const targetR of [2, 3]) {
        const exitN = Math.max(7, Math.round(entryN / 2));
        const r = donchianSweep(g.rows, g.asset, g.frame, entryN, exitN, atrMult, targetR);
        if (r.length < 10) continue;
        const sr = sd(r) > 0 ? mean(r) / sd(r) : 0;
        gridSR.push(sr);
        cells.push({ entryN, atrMult, targetR, n: r.length, netR: +mean(r).toFixed(3), sr: +sr.toFixed(3) });
      }
    }
  }
  const pos = cells.filter((c) => c.netR > 0).length;
  sensOut.push({
    market: `${g.asset}:${g.frame}`,
    variants: cells.length,
    positiveShare: +(pos / cells.length).toFixed(2),
    best: cells.reduce((a, b) => (b.netR > a.netR ? b : a), cells[0]),
    worst: cells.reduce((a, b) => (b.netR < a.netR ? b : a), cells[0]),
    medianNetR: +cells.map((c) => c.netR).sort((a, b) => a - b)[Math.floor(cells.length / 2)].toFixed(3),
    cells,
  });
}

// ---------- C: deflated Sharpe ----------
const trials = gridSR.length + srPool.length;
const varSR = sd([...gridSR, ...srPool]) ** 2;
const gamma = 0.5772156649;
const sr0 = Math.sqrt(varSR) * ((1 - gamma) * PhiInv(1 - 1 / trials) + gamma * PhiInv(1 - 1 / (trials * Math.E)));
for (const r of rowsOut) {
  const s = series(
    plan.find((p) => `${p.asset}:${p.frame} ${p.id}` === r.key)!.rows,
    r.asset, r.frame, r.strategy, plan.find((p) => `${p.asset}:${p.frame} ${p.id}` === r.key)!.exit,
  )!;
  const nets = s.map((x) => x.net);
  const m = mean(nets), sdev = sd(nets);
  const sr = sdev > 0 ? m / sdev : 0;
  const skew = skewOf(nets), kurt = kurtOf(nets);
  const denom = Math.sqrt(Math.max(1e-9, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  const z = ((sr - sr0) * Math.sqrt(nets.length - 1)) / denom;
  r.dsr = { dsr: +Phi(z).toFixed(3), sr0: +sr0.toFixed(3), trials, skew: +skew.toFixed(2), kurt: +kurt.toFixed(2) };
}

const out = {
  generatedAt: new Date().toISOString(),
  trials,
  sr0: +sr0.toFixed(3),
  rows: rowsOut,
  sensitivity: sensOut,
};
writeFileSync("data/stage6-robust.json", JSON.stringify(out, null, 1));

console.log(`trials=${trials} sr0=${sr0.toFixed(3)}`);
for (const r of rowsOut) {
  console.log(
    `${r.key.padEnd(42)} n=${String(r.n).padStart(3)} net=${String(r.netR).padStart(6)} sr=${String(r.sr).padStart(5)} ` +
    `MC p5/p50/p95 ${String(r.mc.p5).padStart(6)}/${String(r.mc.p50).padStart(6)}/${String(r.mc.p95).padStart(6)} P(+)=${r.mc.pPositive} dd95=${r.mc.dd95} ` +
    `DSR=${r.dsr.dsr} folds=${r.folds.join(",")} pos=${r.foldsPositive}/5`,
  );
}
for (const s of sensOut) {
  console.log(`SENS ${String(s.market).padEnd(10)} variants=${s.variants} positive=${s.positiveShare} median=${s.medianNetR} best=${(s.best as {netR:number;entryN:number;atrMult:number;targetR:number}).netR}(${(s.best as {entryN:number}).entryN}/${(s.best as {atrMult:number}).atrMult}/${(s.best as {targetR:number}).targetR}) worst=${(s.worst as {netR:number}).netR}`);
}
