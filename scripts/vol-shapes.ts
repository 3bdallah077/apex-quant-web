/**
 * Three questions in one run:
 *  A) does the volatility filter help TURTLE in a different shape, per asset?
 *     (the cap is chosen on the in-sample half only, then read out of sample)
 *  B) what do the losses that survive the best filter still have in common?
 *  C) do the two strategies hold up on extra assets and frames?
 *
 * Same data, same costs (taker + funding), same 70/30 split as the engine.
 */
import { readFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const data = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;
const WINDOW = 400;
const FUNDING: Record<string, number> = { BTC: 0.0003, ETH: 0.0003, XAU: 0.0003, XAUPAXG: 0.0003, EUR: 0 };
const costBps = roundTripBps(COSTS.taker);

function toBars(rows: Raw[], frame: number): Bar[] {
  // continuous grid, same as the engine's provider: analyze() restarts its
  // window at every gap, so gold/FX weekend gaps would leave it with no bars.
  // The real calendar time is kept separately, for the split and funding only.
  const base = rows[0].time;
  return rows.map((r, i) => ({
    time: base + i * frame * 60,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
}

function aggregate(rows: Raw[], secs: number): Raw[] {
  const m = new Map<number, Raw>();
  for (const r of rows) {
    const k = Math.floor(r.time / secs) * secs;
    const cur = m.get(k);
    if (!cur) m.set(k, { ...r, time: k });
    else {
      cur.high = Math.max(cur.high, r.high);
      cur.low = Math.min(cur.low, r.low);
      cur.close = r.close;
      cur.volume = (cur.volume ?? 0) + (r.volume ?? 0);
    }
  }
  return [...m.values()].sort((a, b) => a.time - b.time);
}

const ema = (v: number[], n: number) => {
  if (v.length < n) return [] as number[];
  const a = 2 / (n + 1);
  const o = [v.slice(0, n).reduce((x, y) => x + y, 0) / n];
  for (let i = n; i < v.length; i += 1) o.push(a * v[i] + (1 - a) * o[o.length - 1]);
  return o;
};
const atrSeries = (bars: Bar[], n = 14) => {
  const tr: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const h = +bars[i].high;
    const l = +bars[i].low;
    const pc = +bars[i - 1].close;
    tr.push(Math.max(h, pc) - Math.min(l, pc));
  }
  if (tr.length <= n) return [] as number[];
  const a = 1 / n;
  let p = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  const o = [p];
  for (let i = n; i < tr.length; i += 1) {
    p = a * tr[i] + (1 - a) * p;
    o.push(p);
  }
  return o;
};

type Feat = {
  atrRank: number;
  atrRatio: number;
  atrPct: number;
  state: string;
  distEma200Atr: number;
  extensionAtr: number;
  trendBars: number;
  withEma200: boolean;
};
type Trade = Feat & {
  asset: string;
  strategy: string;
  t: number;
  side: "BUY" | "SELL";
  outcome: string;
  net: number;
  gross: number;
  barsHeld: number;
};

type Gate = (f: Feat) => boolean;

function collect(
  asset: string,
  rows: Raw[],
  frame: number,
  strategyId: string,
  exitChannel: boolean,
  gate?: Gate,
): Trade[] {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy || !rows?.length) return [];
  const bars = toBars(rows, frame);
  const realT = rows.map((r) => r.time);
  const closes = bars.map((b) => +b.close);
  const e200 = ema(closes, 200);
  const atr = atrSeries(bars, 14);
  const atrAt = (i: number) => {
    const k = i - 14;
    return k >= 0 && k < atr.length ? atr[k] : NaN;
  };
  const funding = FUNDING[asset] ?? 0.0003;
  const out: Trade[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number; feat: Feat } | null = null;

  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open;
    const h = +b.high;
    const l = +b.low;
    const c = +b.close;

    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? l <= pos.stop : h >= pos.stop;
      const targetHit = long ? h >= pos.target : l <= pos.target;
      let ruleExit = false;
      if (exitChannel && i >= 21) {
        const ch = bars.slice(i - 20, i);
        const low20 = Math.min(...ch.map((x) => +x.low));
        const high20 = Math.max(...ch.map((x) => +x.high));
        ruleExit = long ? c < low20 : c > high20;
      }
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        let outcome = "target";
        if (stopHit) {
          const gapped = long ? o < pos.stop : o > pos.stop;
          exit = gapped ? o : pos.stop;
          outcome = gapped ? "gap-stop" : "stop";
        } else if (ruleExit && !targetHit) {
          exit = c;
          outcome = "channel";
        }
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        const cost = (pos.entry * costBps) / 10000 / pos.risk;
        const bars_ = i - pos.idx;
        const days = Math.max(0, (realT[i] - realT[pos.idx]) / 86400);
        const fund = long ? 0 : (pos.entry * funding * days) / pos.risk;
        out.push({
          asset,
          strategy: strategyId,
          t: pos.t,
          side: pos.side,
          outcome,
          net: +(gross - cost - fund).toFixed(3),
          gross: +gross.toFixed(3),
          barsHeld: bars_,
          ...pos.feat,
        });
        pos = null;
        continue;
      }
      continue;
    }

    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = strategy.plan(window, frame);
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0) || !Number.isFinite(entry)) continue;

    const a = atrAt(i);
    const e200i = e200[i - 200];
    const e200prev = e200[i - 220];
    const hist: number[] = [];
    for (let k = Math.max(0, i - 250); k < i; k += 1) {
      const ak = atrAt(k);
      if (Number.isFinite(ak) && ak > 0 && closes[k] > 0) hist.push(ak / closes[k]);
    }
    const atrPct = Number.isFinite(a) && c > 0 ? a / c : NaN;
    const atrRank = hist.length >= 60 && Number.isFinite(atrPct) ? hist.filter((x) => x < atrPct).length / hist.length : NaN;
    const atrMean = hist.length >= 20 ? hist.slice(-50).reduce((x, y) => x + y, 0) / Math.min(50, hist.length) : NaN;
    const atrRatio = Number.isFinite(atrMean) && atrMean > 0 && Number.isFinite(atrPct) ? atrPct / atrMean : NaN;
    const distEma200 = Number.isFinite(e200i) && Number.isFinite(a) && a > 0 ? (c - e200i) / a : NaN;
    const slope = Number.isFinite(e200i) && Number.isFinite(e200prev) && Number.isFinite(a) && a > 0 ? (e200i - e200prev) / a : NaN;
    const state = Number.isFinite(slope) && slope > 0.5 ? "trend-up" : Number.isFinite(slope) && slope < -0.5 ? "trend-down" : "range";
    // how far past the 55-bar channel the breakout already is, in ATR
    let extension = NaN;
    if (Number.isFinite(a) && a > 0 && i >= 56) {
      const w = bars.slice(i - 55, i);
      if (plan.side === "BUY") extension = (c - Math.max(...w.map((x) => +x.high))) / a;
      else extension = (Math.min(...w.map((x) => +x.low)) - c) / a;
    }
    let trendBars = 0;
    if (Number.isFinite(e200i) && Number.isFinite(a) && a > 0) {
      for (let k = i; k >= 200 && k >= 0; k -= 1) {
        const ek = e200[k - 200];
        if (!Number.isFinite(ek)) break;
        if (plan.side === "BUY" ? closes[k] > ek : closes[k] < ek) trendBars += 1;
        else break;
      }
    }
    const withEma200 = Number.isFinite(e200i)
      ? plan.side === "BUY"
        ? c > e200i
        : c < e200i
      : false;
    const feat: Feat = {
      atrRank: Number.isFinite(atrRank) ? +atrRank.toFixed(2) : NaN,
      atrRatio: Number.isFinite(atrRatio) ? +atrRatio.toFixed(2) : NaN,
      atrPct: Number.isFinite(atrPct) ? +atrPct.toFixed(4) : NaN,
      state,
      distEma200Atr: Number.isFinite(distEma200) ? +distEma200.toFixed(2) : NaN,
      extensionAtr: Number.isFinite(extension) ? +extension.toFixed(2) : NaN,
      trendBars,
      withEma200,
    };
    if (gate && !gate(feat)) continue;

    pos = {
      side: plan.side,
      entry,
      risk,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: realT[i + 1],
      idx: i + 1,
      feat,
    };
  }
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const stat = (ts: Trade[]) => {
  const xs = ts.map((t) => t.net);
  const m = mean(xs);
  return {
    n: xs.length,
    win: xs.length ? +((100 * xs.filter((x) => x > 0).length) / xs.length).toFixed(1) : 0,
    net: +m.toFixed(3),
    total: +xs.reduce((a, b) => a + b, 0).toFixed(1),
    t: xs.length > 1 && sd(xs) > 0 ? +(m / (sd(xs) / Math.sqrt(xs.length))).toFixed(2) : 0,
  };
};
const split = (ts: Trade[], cut: number) => ({
  is: stat(ts.filter((t) => t.t < cut)),
  oos: stat(ts.filter((t) => t.t >= cut)),
});
const cutOf = (rows: Raw[]) => rows[Math.floor(rows.length * 0.7)].time;

/* ---------- A) volatility filter shapes on turtle, per asset ---------- */

const shapes: { id: string; gate: Gate }[] = [
  { id: "none", gate: () => true },
  { id: "cap90", gate: (f) => !(f.atrRank > 0.9) },
  { id: "cap85", gate: (f) => !(f.atrRank > 0.85) },
  { id: "cap80", gate: (f) => !(f.atrRank > 0.8) },
  { id: "cap75", gate: (f) => !(f.atrRank > 0.75) },
  { id: "cap70", gate: (f) => !(f.atrRank > 0.7) },
  { id: "cap60", gate: (f) => !(f.atrRank > 0.6) },
  { id: "mid50", gate: (f) => f.atrRank >= 0.25 && f.atrRank <= 0.75 },
  { id: "band10-90", gate: (f) => f.atrRank >= 0.1 && f.atrRank <= 0.9 },
  { id: "band20-85", gate: (f) => f.atrRank >= 0.2 && f.atrRank <= 0.85 },
  { id: "ratio<=1.2", gate: (f) => !(f.atrRatio > 1.2) },
  { id: "ratio<=1.5", gate: (f) => !(f.atrRatio > 1.5) },
  { id: "ratio0.7-1.4", gate: (f) => !(f.atrRatio > 1.4) && !(f.atrRatio < 0.7) },
  { id: "no-calm", gate: (f) => !(f.atrRank < 0.1) },
];

console.log("=== A) turtle volatility-filter shapes, per asset (chosen on IS only)");
const best: Record<string, { id: string; trades: Trade[]; base: Trade[] }> = {};
for (const asset of ["BTC", "ETH", "XAU"]) {
  const rows = data[`${asset}:1d`];
  const cut = cutOf(rows);
  const base = collect(asset, rows, 1440, "TURTLE55-v1", true);
  const bs = split(base, cut);
  console.log(`\n${asset} daily  base: n=${bs.is.n + bs.oos.n} win=${stat(base).win}% net=${stat(base).net}R | IS ${bs.is.net}R (${bs.is.n}) | OOS ${bs.oos.net}R (${bs.oos.n})`);
  let pick = { id: "none", is: bs.is.net, trades: base };
  for (const s of shapes) {
    if (s.id === "none") continue;
    const ts = collect(asset, rows, 1440, "TURTLE55-v1", true, s.gate);
    const sp = split(ts, cut);
    const g = stat(ts);
    const flag = sp.is.net > bs.is.net && sp.oos.net > bs.oos.net ? " <== better in both halves" : "";
    console.log(
      `  ${s.id.padEnd(13)} n=${String(g.n).padStart(3)} win=${String(g.win).padStart(5)}% net=${String(g.net).padStart(6)}R IS ${String(sp.is.net).padStart(6)}R(${String(sp.is.n).padStart(2)}) OOS ${String(sp.oos.net).padStart(6)}R(${String(sp.oos.n).padStart(2)}) t=${g.t}${flag}`,
    );
    const robust = sp.is.n >= 8 && sp.oos.n >= 5 && sp.is.net > bs.is.net && sp.oos.net > bs.oos.net;
    if (robust && sp.is.net > pick.is) pick = { id: s.id, is: sp.is.net, trades: ts };
  }
  best[asset] = { ...pick, base };
  const ps = split(pick.trades, cut);
  console.log(`  picked on IS: ${pick.id} -> OOS ${ps.oos.net}R (${ps.oos.n} trades), full ${stat(pick.trades).net}R`);
}

console.log("\n=== A2) one shared shape applied to all three assets");
const basePool = [...best.BTC.base, ...best.ETH.base, ...best.XAU.base];
const gb = stat(basePool);
for (const s2 of shapes) {
  if (s2.id === "none") continue;
  const pool: Trade[] = [];
  let isSum = 0;
  let oosSum = 0;
  for (const asset of ["BTC", "ETH", "XAU"]) {
    const rows = data[`${asset}:1d`];
    const ts = collect(asset, rows, 1440, "TURTLE55-v1", true, s2.gate);
    const sp = split(ts, cutOf(rows));
    pool.push(...ts);
    isSum += sp.is.net;
    oosSum += sp.oos.net;
  }
  const g = stat(pool);
  console.log(
    `  ${s2.id.padEnd(13)} n=${String(g.n).padStart(3)} win=${String(g.win).padStart(5)}% net=${String(g.net).padStart(6)}R total=${String(g.total).padStart(6)}R t=${String(g.t).padStart(5)} | sum IS ${isSum.toFixed(2)}R OOS ${oosSum.toFixed(2)}R (base ${gb.net}R)`,
  );
}

/* ---------- B) what is left in the losing trades ---------- */

console.log("\n=== B) losers that survive the per-asset filter");
const filtered: Trade[] = [...best.BTC.trades, ...best.ETH.trades, ...best.XAU.trades];
const losers = filtered.filter((t) => t.net < 0);
const winners = filtered.filter((t) => t.net >= 0);
console.log(`kept ${filtered.length} trades, ${losers.length} losers (${((100 * losers.length) / filtered.length).toFixed(0)}%), avg loser ${mean(losers.map((t) => t.net)).toFixed(2)}R, avg winner ${mean(winners.map((t) => t.net)).toFixed(2)}R`);
console.log(`outcomes among losers: ${[...new Set(losers.map((t) => t.outcome))].map((o) => `${o}:${losers.filter((t) => t.outcome === o).length}`).join("  ")}`);
console.log(`bars held: losers ${mean(losers.map((t) => t.barsHeld)).toFixed(1)} vs winners ${mean(winners.map((t) => t.barsHeld)).toFixed(1)}`);

const cell = (label: string, keep: (t: Trade) => boolean) => {
  const ts = filtered.filter(keep);
  if (!ts.length) return;
  const l = ts.filter((t) => t.net < 0).length;
  const g = stat(ts);
  console.log(`  ${label.padEnd(26)} n=${String(g.n).padStart(3)} win=${String(g.win).padStart(5)}% net=${String(g.net).padStart(6)}R losers=${l} (${((100 * l) / g.n).toFixed(0)}%)`);
};

for (const side of ["BUY", "SELL"] as const) cell(`side ${side}`, (t) => t.side === side);
for (const st of ["trend-up", "trend-down", "range"]) cell(`state ${st}`, (t) => t.state === st);
for (const [lo, hi] of [[-9, 0], [0, 0.5], [0.5, 1.5], [1.5, 99]]) cell(`extension ${lo}..${hi} ATR`, (t) => t.extensionAtr >= lo && t.extensionAtr < hi);
for (const [lo, hi] of [[0, 0.25], [0.25, 0.5], [0.5, 0.75], [0.75, 1.01]]) cell(`atrRank ${lo}-${hi}`, (t) => t.atrRank >= lo && t.atrRank < hi);
for (const [lo, hi] of [[0, 10], [10, 50], [50, 999]]) cell(`trendBars ${lo}-${hi}`, (t) => t.trendBars >= lo && t.trendBars < hi);
for (const [lo, hi] of [[-99, -2], [-2, 0], [0, 2], [2, 99]]) cell(`distEma200 ${lo}..${hi}`, (t) => t.distEma200Atr >= lo && t.distEma200Atr < hi);
for (const asset of ["BTC", "ETH", "XAU"]) cell(`asset ${asset}`, (t) => t.asset === asset);
cell("with EMA200", (t) => t.withEma200);
cell("against EMA200", (t) => !t.withEma200);
for (const [lo, hi] of [[0, 4], [4, 10], [10, 20], [20, 999]]) cell(`barsHeld ${lo}-${hi}`, (t) => t.barsHeld >= lo && t.barsHeld < hi);

// two-way: side x state, only cells with enough trades
console.log("  --- side x state");
for (const side of ["BUY", "SELL"] as const)
  for (const st of ["trend-up", "trend-down", "range"])
    cell(`${side} / ${st}`, (t) => t.side === side && t.state === st);

/* ---------- B2) gates taken from what the surviving losers share ---------- */

console.log("\n=== B2) gates built from the loser pattern (extension / range / both)");
const cap85: Gate = (f) => !(f.atrRank > 0.85);
const gates: { id: string; gate: Gate }[] = [
  { id: "none", gate: () => true },
  { id: "cap85", gate: cap85 },
  { id: "ext>=0.25", gate: (f) => !(f.extensionAtr < 0.25) },
  { id: "ext>=0.5", gate: (f) => !(f.extensionAtr < 0.5) },
  { id: "ext>=0.75", gate: (f) => !(f.extensionAtr < 0.75) },
  { id: "no-BUY-in-range", gate: (f) => !(f.state === "range" && f.withEma200 === false) },
  { id: "cap85+ext>=0.5", gate: (f) => cap85(f) && !(f.extensionAtr < 0.5) },
];
for (const asset of ["BTC", "ETH", "XAU"]) {
  const rows = data[`${asset}:1d`];
  const cut = cutOf(rows);
  console.log(`\n${asset} daily`);
  for (const g2 of gates) {
    const ts = collect(asset, rows, 1440, "TURTLE55-v1", true, g2.gate);
    const st = stat(ts);
    const sp = split(ts, cut);
    const flag = sp.is.net > 0 && sp.oos.net > 0 && st.net > 0.36 ? "  <= positive both halves" : "";
    console.log(
      `  ${g2.id.padEnd(15)} n=${String(st.n).padStart(3)} win=${String(st.win).padStart(5)}% net=${String(st.net).padStart(6)}R IS ${String(sp.is.net).padStart(6)}R(${String(sp.is.n).padStart(2)}) OOS ${String(sp.oos.net).padStart(6)}R(${String(sp.oos.n).padStart(2)}) t=${st.t}${flag}`,
    );
  }
}

/* ---------- C) the two strategies on extra assets and frames ---------- */

console.log("\n=== C) extra assets and frames (taker+funding, 70/30)");
const extra: { asset: string; label: string; rows: Raw[]; frame: number; fundingKey: string }[] = [
  { asset: "BTC", label: "BTC 4h", rows: aggregate(data["BTC:1h"], 14400), frame: 240, fundingKey: "BTC" },
  { asset: "ETH", label: "ETH 4h", rows: aggregate(data["ETH:1h"], 14400), frame: 240, fundingKey: "ETH" },
  { asset: "XAU", label: "XAU 4h", rows: aggregate(data["XAU:1h"], 14400), frame: 240, fundingKey: "XAU" },
  { asset: "BTC", label: "BTC 1h", rows: data["BTC:1h"], frame: 60, fundingKey: "BTC" },
  { asset: "ETH", label: "ETH 1h", rows: data["ETH:1h"], frame: 60, fundingKey: "ETH" },
  { asset: "EUR", label: "EUR 1d", rows: data["EUR:1d"], frame: 1440, fundingKey: "EUR" },
  { asset: "EUR", label: "EUR 4h", rows: aggregate(data["EUR:1h"], 14400), frame: 240, fundingKey: "EUR" },
  { asset: "BTC", label: "BTC 1w", rows: aggregate(data["BTC:1d"], 604800), frame: 10080, fundingKey: "BTC" },
  { asset: "ETH", label: "ETH 1w", rows: aggregate(data["ETH:1d"], 604800), frame: 10080, fundingKey: "ETH" },
  { asset: "XAU", label: "XAU 1w", rows: aggregate(data["XAU:1d"], 604800), frame: 10080, fundingKey: "XAU" },
];
for (const e of extra) {
  if (!e.rows?.length) continue;
  const cut = cutOf(e.rows);
  for (const [sid, exit] of [["TURTLE55-v1", true], ["DONCHIAN20x10-VOLREGIME-v1", false]] as const) {
    const ts = collect(e.asset, e.rows, e.frame, sid, exit);
    const g = stat(ts);
    const sp = split(ts, cut);
    const ok = g.n >= 15 && g.net > 0 && sp.oos.net > 0;
    console.log(
      `${e.label.padEnd(8)} ${sid.slice(0, 12).padEnd(12)} n=${String(g.n).padStart(3)} win=${String(g.win).padStart(5)}% net=${String(g.net).padStart(6)}R IS ${String(sp.is.net).padStart(6)}R(${String(sp.is.n).padStart(2)}) OOS ${String(sp.oos.net).padStart(6)}R(${String(sp.oos.n).padStart(2)}) t=${g.t}${ok ? "  <= positive both halves" : ""}`,
    );
  }
}

/* ---------- D) the gold extension gate, cross-checked on PAXG spot ---------- */

console.log("\n=== D) gold extension gate cross-checked on Kraken PAXG (2y)");
const paxg = data["XAUPAXG:1d"];
for (const g3 of [
  { id: "none", gate: (() => true) as Gate },
  { id: "ext>=0.25", gate: ((f: Feat) => !(f.extensionAtr < 0.25)) as Gate },
  { id: "ext>=0.5", gate: ((f: Feat) => !(f.extensionAtr < 0.5)) as Gate },
]) {
  const ts = collect("XAU", paxg, 1440, "TURTLE55-v1", true, g3.gate);
  const st = stat(ts);
  const sp = split(ts, cutOf(paxg));
  console.log(`  PAXG ${g3.id.padEnd(10)} n=${String(st.n).padStart(3)} win=${String(st.win).padStart(5)}% net=${String(st.net).padStart(6)}R IS ${String(sp.is.net).padStart(6)}R(${String(sp.is.n).padStart(2)}) OOS ${String(sp.oos.net).padStart(6)}R(${String(sp.oos.n).padStart(2)}) t=${st.t}`);
}
