/**
 * Cross-check against the V3 written specification (strategy_spec_handoff.md).
 *
 * Implements the spec literally and then ablates one item at a time, so the
 * difference between two faithful-looking engines is attributed, not guessed.
 *
 * Run: node node_modules/tsx/dist/cli.mjs scripts/spec-crosscheck.ts
 */
import { readFileSync, writeFileSync } from "node:fs";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/gold-daily-exness.json", "utf8")) as Record<string, R[]>;
const rows = D["XAUUSD"];
const BPS = 2.5;
const CUT = Date.UTC(2024, 0, 1) / 1000;

type Cfg = {
  trPrevClose: boolean;        // spec §1: TR uses the previous close
  atrFirstAtN: boolean;        // spec §2: Wilder seeding, first valid at index n
  anchorSignalClose: boolean;  // spec §3-4: stop/target anchored to the signal bar's close
  resumeOnExitBar: boolean;    // spec §9: the exit bar may carry the next decision
  specWarmup: boolean;         // spec §7: first possible signal per strategy
};

const SPEC: Cfg = { trPrevClose: true, atrFirstAtN: true, anchorSignalClose: true, resumeOnExitBar: true, specWarmup: true };
// The engine as it is implemented in this project today.
const MINE: Cfg = { trPrevClose: false, atrFirstAtN: false, anchorSignalClose: false, resumeOnExitBar: false, specWarmup: false };

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function atrSeries(cfg: Cfg, n: number): (number | null)[] {
  const tr: number[] = new Array(rows.length).fill(0);
  for (let i = 1; i < rows.length; i += 1) {
    const b = rows[i];
    const prevClose = cfg.trPrevClose ? rows[i - 1].close : b.close;
    tr[i] = Math.max(b.high, prevClose) - Math.min(b.low, prevClose);
  }
  const out: (number | null)[] = new Array(rows.length).fill(null);
  const firstIdx = cfg.atrFirstAtN ? n : n - 1;
  if (rows.length <= firstIdx) return out;
  out[firstIdx] = mean(tr.slice(1, firstIdx + 1));
  for (let i = firstIdx + 1; i < rows.length; i += 1) {
    out[i] = ((out[i - 1] as number) * (n - 1) + tr[i]) / n;
  }
  return out;
}

function ema(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < n) return out;
  let prev = mean(values.slice(0, n));
  out[n - 1] = prev;
  const a = 2 / (n + 1);
  for (let i = n; i < values.length; i += 1) {
    prev = a * values[i] + (1 - a) * prev;
    out[i] = prev;
  }
  return out;
}

type Trade = { entryDate: number; net: number };
type Sim = { trades: Trade[]; blocked: number };

function simulate(kind: "TURTLE" | "DONCHIAN", cfg: Cfg): Sim {
  const closes = rows.map((r) => r.close);
  const atrStop = atrSeries(cfg, kind === "TURTLE" ? 20 : 14);
  const atr14 = atrSeries(cfg, 14);
  const ema200 = kind === "DONCHIAN" ? ema(closes, 200) : [];
  const n = kind === "TURTLE" ? 55 : 20;
  const warm = cfg.specWarmup ? (kind === "TURTLE" ? 55 : 219) : (kind === "TURTLE" ? 60 : 270);

  const trades: Trade[] = [];
  let blocked = 0;
  let i = warm;
  while (i < rows.length - 1) {
    const b = rows[i];
    const chHigh = Math.max(...rows.slice(i - n, i).map((r) => r.high));
    const chLow = Math.min(...rows.slice(i - n, i).map((r) => r.low));
    const a = atrStop[i];
    let side: 1 | -1 | 0 = 0;
    if (a !== null && b.close > chHigh) side = 1;
    else if (a !== null && b.close < chLow) side = -1;

    let ok = side !== 0;
    if (ok && kind === "TURTLE") {
      const a14 = atr14[i];
      if (a14 === null) ok = false;
      else {
        const ext = side === 1 ? (b.close - chHigh) / a14 : (chLow - b.close) / a14;
        if (!(ext >= 0.25)) ok = false; // XAU gate, spec §8
      }
    }
    if (ok && kind === "DONCHIAN") {
      const e = ema200[i], eBack = ema200[i - 20];
      if (e === null || eBack === null) ok = false;
      else if (side === 1 && !(b.close > e && e > eBack)) ok = false;
      else if (side === -1 && !(b.close < e && e < eBack)) ok = false;
      // volatility band, trailing 250 bars including the current one
      const ratios: number[] = [];
      for (let j = Math.max(0, i - 249); j <= i; j += 1) {
        const aj = atr14[j];
        if (aj !== null && aj > 0 && closes[j] > 0) ratios.push(aj / closes[j]);
      }
      if (ok) {
        if (ratios.length < 100) ok = false;
        else {
          const s = [...ratios].sort((x, y) => x - y);
          const lo = s[Math.floor(0.1 * s.length)];
          const hi = s[Math.floor(0.75 * s.length)];
          const r = (atr14[i] as number) / closes[i];
          if (!(r >= lo && r <= hi)) ok = false;
        }
      }
      if (ok) {
        const span = b.high - b.low;
        const clv = span > 0 ? (side === 1 ? (b.close - b.low) / span : (b.high - b.close) / span) : 0;
        if (!(clv >= 0.65)) ok = false;
      }
      if (ok) {
        const a14 = atr14[i] as number;
        if (side === 1 && b.close - chHigh > a14) ok = false;
        if (side === -1 && chLow - b.close > a14) ok = false;
      }
    }
    if (!ok) {
      i += 1;
      continue;
    }
    // entry at the next open, stop anchored per config
    const entry = rows[i + 1].open;
    const stop = cfg.anchorSignalClose
      ? (side === 1 ? b.close - 2 * (a as number) : b.close + 2 * (a as number))
      : (side === 1 ? entry - 2 * (a as number) : entry + 2 * (a as number));
    const target = cfg.anchorSignalClose
      ? (side === 1 ? b.close + 4 * (a as number) : b.close - 4 * (a as number))
      : (side === 1 ? entry + 4 * (a as number) : entry - 4 * (a as number));
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) {
      i += 1;
      continue;
    }
    let exit: number | null = null;
    let exitAt = -1;
    for (let c = i + 1; c < rows.length; c += 1) {
      const bar = rows[c];
      const stopHit = side === 1 ? bar.low <= stop : bar.high >= stop;
      const targetHit = side === 1 ? bar.high >= target : bar.low <= target;
      if (stopHit) {
        exit = stop;
        exitAt = c;
        break;
      }
      if (targetHit) {
        exit = target;
        exitAt = c;
        break;
      }
    }
    if (exit === null) {
      blocked += 1;
      break;
    }
    const gross = ((exit - entry) * side) / risk;
    trades.push({ entryDate: rows[i + 1].time, net: gross - (entry * BPS) / 10000 / risk });
    // resume scanning at the exit bar (spec) or the bar after it
    i = cfg.resumeOnExitBar ? exitAt : exitAt + 1;
  }
  return { trades, blocked };
}

const stats = (t: Trade[]) => {
  const v = t.map((x) => x.net);
  let eq = 0, peak = 0, dd = 0;
  for (const x of v) { eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  return { n: v.length, totalR: +v.reduce((a, b) => a + b, 0).toFixed(2), avgR: +(v.length ? mean(v) : 0).toFixed(3), dd: +dd.toFixed(2) };
};

const row = (label: string, s: { n: number; totalR: number; avgR: number; dd: number }) =>
  `${label.padEnd(34)} n=${String(s.n).padStart(3)}  totalR=${String(s.totalR).padStart(7)}  avgR=${String(s.avgR).padStart(6)}  dd=${String(s.dd).padStart(5)}`;

const out: Record<string, unknown> = {};
for (const kind of ["TURTLE", "DONCHIAN"] as const) {
  console.log(`\n=== ${kind} ===`);
  const spec = simulate(kind, SPEC);
  console.log(row("spec-literal", stats(spec.trades)));
  const specTrain = spec.trades.filter((t) => t.entryDate < CUT);
  const specTest = spec.trades.filter((t) => t.entryDate >= CUT);
  console.log(`  spec split: train ${stats(specTrain).n} trades ${stats(specTrain).totalR}R | test ${stats(specTest).n} trades ${stats(specTest).totalR}R`);
  console.log(row("mine (all flags off)", stats(simulate(kind, MINE).trades)));
  const flips: [string, Cfg][] = [
    ["+ TR uses previous close", { ...MINE, trPrevClose: true }],
    ["+ ATR first valid at n", { ...MINE, atrFirstAtN: true }],
    ["+ stop/target from signal close", { ...MINE, anchorSignalClose: true }],
    ["+ resume on the exit bar", { ...MINE, resumeOnExitBar: true }],
    ["+ spec warm-up", { ...MINE, specWarmup: true }],
  ];
  for (const [label, cfg] of flips) console.log(row(label, stats(simulate(kind, cfg).trades)));
  out[kind] = {
    specLiteral: { full: stats(spec.trades), train: stats(specTrain), test: stats(specTest) },
    specNets: spec.trades.map((x) => +x.net.toFixed(6)),
    mine: stats(simulate(kind, MINE).trades),
    ablation: Object.fromEntries(flips.map(([label, cfg]) => [label, stats(simulate(kind, cfg).trades)])),
  };
}
writeFileSync(
  "data/spec-crosscheck.json",
  JSON.stringify(
    {
      series: "Exness XAUUSD daily, 3000 bars, 2017-03-19..2026-12-28",
      split: { train: "2017-01-01..2023-12-31", test: "2024-01-01..2026-12-28" },
      cost: "Exness XAU 2.5 bps round trip",
      spec: "docs/strategy-spec.md (V3 written specification, implemented literally)",
      results: out,
    },
    null,
    1,
  ),
);
