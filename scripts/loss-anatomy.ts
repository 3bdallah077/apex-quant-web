/**
 * Loss anatomy: every trade from the two candidates, with the market state at
 * entry, so losing trades can be compared with winning ones instead of guessed
 * at. Same data, same costs, same 70/30 split as the engine.
 */
import { readFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const FUNDING = 0.0003;
const WINDOW = 400;
const FRAME = 1440;
const data = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;

function toBars(rows: Raw[]): Bar[] {
  const base = rows[0].time;
  return rows.map((r, i) => ({
    time: base + i * FRAME * 60,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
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

type Trade = {
  asset: string;
  strategy: string;
  t: number;
  side: "BUY" | "SELL";
  outcome: string;
  net: number;
  barsHeld: number;
  state: "trend-up" | "trend-down" | "range";
  atrPct: number;
  atrPctRank: number;
  distEma200Atr: number;
  clv: number;
  ema200SlopeAtr: number;
  rangeWidthAtr: number;
  moveBeforeAtr: number;
};

function collect(asset: string, strategyId: string, exitChannel: boolean): Trade[] {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy) return [];
  const bars = toBars(data[`${asset}:1d`]);
  const closes = bars.map((b) => +b.close);
  const e200 = ema(closes, 200);
  const e50 = ema(closes, 50);
  const atr = atrSeries(bars, 14);
  const atrAt = (i: number) => {
    const k = i - 14;
    return k >= 0 && k < atr.length ? atr[k] : NaN;
  };
  const costBps = roundTripBps(COSTS.taker);
  const out: Trade[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number; feat: Omit<Trade, "t" | "side" | "outcome" | "net" | "barsHeld" | "asset" | "strategy"> } | null = null;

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
      let channelHit = false;
      if (exitChannel && i >= 21) {
        const ch = bars.slice(i - 20, i);
        const low20 = Math.min(...ch.map((x) => +x.low));
        const high20 = Math.max(...ch.map((x) => +x.high));
        channelHit = long ? c < low20 : c > high20;
      }
      if (stopHit || targetHit || channelHit) {
        let exit = pos.target;
        let outcome = "target";
        if (stopHit) {
          const gapped = long ? o < pos.stop : o > pos.stop;
          exit = gapped ? o : pos.stop;
          outcome = gapped ? "gap-stop" : "stop";
        } else if (channelHit && !targetHit) {
          exit = c;
          outcome = "channel";
        }
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        const cost = (pos.entry * costBps) / 10000 / pos.risk;
        const days = Math.max(0, (+b.time - pos.t) / 86400);
        const fund = long ? 0 : (pos.entry * FUNDING * days) / pos.risk;
        out.push({
          asset,
          strategy: strategyId,
          t: pos.t,
          side: pos.side,
          outcome,
          net: +(gross - cost - fund).toFixed(3),
          barsHeld: i - pos.idx,
          ...pos.feat,
        });
        pos = null;
        continue;
      }
      continue;
    }

    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = strategy.plan(window, FRAME);
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0) || !Number.isFinite(entry)) continue;

    const a = atrAt(i);
    const e200i = e200[i - 200];
    const e200prev = e200[i - 220];
    const e50i = e50[i - 50];
    const hist: number[] = [];
    for (let k = Math.max(0, i - 250); k < i; k += 1) {
      const ak = atrAt(k);
      if (Number.isFinite(ak) && ak > 0) hist.push(ak / closes[k]);
    }
    const atrPct = Number.isFinite(a) ? a / c : NaN;
    const rank = hist.length ? hist.filter((x) => x < atrPct).length / hist.length : NaN;
    const distEma200 = Number.isFinite(e200i) ? (c - e200i) / a : NaN;
    const slope = Number.isFinite(e200i) && Number.isFinite(e200prev) ? (e200i - e200prev) / a : NaN;
    const state: Trade["state"] =
      Number.isFinite(slope) && slope > 0.5 ? "trend-up" : Number.isFinite(slope) && slope < -0.5 ? "trend-down" : "range";
    const ch20 = bars.slice(Math.max(0, i - 20), i);
    const rangeWidth = ch20.length ? (Math.max(...ch20.map((x) => +x.high)) - Math.min(...ch20.map((x) => +x.low))) / a : NaN;
    const moveBefore = i >= 5 ? (c - closes[i - 5]) / a : NaN;
    const clv = h > l ? (plan.side === "BUY" ? (c - l) / (h - l) : (h - c) / (h - l)) : NaN;

    pos = {
      side: plan.side,
      entry,
      risk,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: +next.time,
      idx: i + 1,
      feat: {
        state,
        atrPct: +atrPct.toFixed(4),
        atrPctRank: +rank.toFixed(2),
        distEma200Atr: +distEma200.toFixed(2),
        clv: +clv.toFixed(2),
        ema200SlopeAtr: +slope.toFixed(2),
        rangeWidthAtr: +rangeWidth.toFixed(2),
        moveBeforeAtr: +moveBefore.toFixed(2),
      },
    };
    void e50i;
  }
  return out;
}

const all: Trade[] = [];
for (const asset of ["XAU", "BTC", "ETH"]) {
  all.push(...collect(asset, "DONCHIAN20x10-VOLREGIME-v1", false));
  all.push(...collect(asset, "TURTLE55-v1", true));
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const groupStats = (ts: Trade[]) => ({
  n: ts.length,
  win: ts.length ? +((100 * ts.filter((t) => t.net > 0).length) / ts.length).toFixed(1) : 0,
  net: +mean(ts.map((t) => t.net)).toFixed(3),
  total: +ts.reduce((a, b) => a + b.net, 0).toFixed(1),
});

console.log("=== overall per asset/strategy");
for (const asset of ["XAU", "BTC", "ETH"]) {
  for (const s of ["DONCHIAN20x10-VOLREGIME-v1", "TURTLE55-v1"]) {
    const ts = all.filter((t) => t.asset === asset && t.strategy === s);
    const g = groupStats(ts);
    const losers = ts.filter((t) => t.net < 0);
    console.log(
      `${asset} ${s.padEnd(26)} n=${g.n} win=${g.win}% net=${g.net}R total=${g.total}R | losers=${losers.length} avgLoser=${mean(losers.map((t) => t.net)).toFixed(2)}R avgBarsHeld=${mean(losers.map((t) => t.barsHeld)).toFixed(1)}`,
    );
  }
}

console.log("\n=== outcome mix");
const outcomes = new Map<string, number>();
for (const t of all) outcomes.set(t.outcome, (outcomes.get(t.outcome) ?? 0) + 1);
console.log([...outcomes.entries()].map(([k, v]) => `${k}:${v}`).join("  "));

console.log("\n=== losers vs winners by market state at entry");
for (const state of ["trend-up", "trend-down", "range"]) {
  const ts = all.filter((t) => t.state === state);
  const l = ts.filter((t) => t.net < 0);
  const w = ts.filter((t) => t.net > 0);
  console.log(
    `${state.padEnd(10)} n=${String(ts.length).padStart(3)} win=${((100 * w.length) / (ts.length || 1)).toFixed(1)}% net=${mean(ts.map((t) => t.net)).toFixed(3)}R | losers=${l.length} (${((100 * l.length) / (ts.length || 1)).toFixed(0)}% of trades)`,
  );
}

console.log("\n=== losers vs winners by ATR percentile at entry");
for (const [lo, hi] of [[0, 0.25], [0.25, 0.5], [0.5, 0.75], [0.75, 1.01]]) {
  const ts = all.filter((t) => t.atrPctRank >= lo && t.atrPctRank < hi);
  const g = groupStats(ts);
  const l = ts.filter((t) => t.net < 0).length;
  console.log(`atrRank ${lo}-${hi}: n=${String(g.n).padStart(3)} win=${g.win}% net=${g.net}R losers=${l}`);
}

console.log("\n=== losers vs winners by distance from EMA200 (in ATR)");
for (const [lo, hi] of [[-99, -1], [-1, 0], [0, 1], [1, 3], [3, 99]]) {
  const ts = all.filter((t) => t.distEma200Atr >= lo && t.distEma200Atr < hi);
  const g = groupStats(ts);
  const l = ts.filter((t) => t.net < 0).length;
  console.log(`dist ${lo}..${hi}: n=${String(g.n).padStart(3)} win=${g.win}% net=${g.net}R losers=${l}`);
}

console.log("\n=== losers vs winners by CLV at entry");
for (const [lo, hi] of [[0, 0.65], [0.65, 0.8], [0.8, 1.01]]) {
  const ts = all.filter((t) => t.clv >= lo && t.clv < hi);
  const g = groupStats(ts);
  console.log(`clv ${lo}-${hi}: n=${String(g.n).padStart(3)} win=${g.win}% net=${g.net}R`);
}

console.log("\n=== losers vs winners by 20-day channel width (ATR)");
for (const [lo, hi] of [[0, 1.5], [1.5, 2.5], [2.5, 99]]) {
  const ts = all.filter((t) => t.rangeWidthAtr >= lo && t.rangeWidthAtr < hi);
  const g = groupStats(ts);
  console.log(`rangeWidth ${lo}-${hi}: n=${String(g.n).padStart(3)} win=${g.win}% net=${g.net}R`);
}

console.log("\n=== losers vs winners by prior 5-bar move (ATR)");
for (const [lo, hi] of [[-99, -2], [-2, 0], [0, 2], [2, 99]]) {
  const ts = all.filter((t) => t.moveBeforeAtr >= lo && t.moveBeforeAtr < hi);
  const g = groupStats(ts);
  console.log(`move5 ${lo}-${hi}: n=${String(g.n).padStart(3)} win=${g.win}% net=${g.net}R`);
}

// candidate filters: measure IS and OOS impact on the pooled set
const cut = (t: Trade) => t.t < 0; // placeholder, replaced below
void cut;
console.log("\n=== filter impact (pooled, IS vs OOS by time split of each asset series)");
const splits = new Map<string, number>();
for (const asset of ["XAU", "BTC", "ETH"]) {
  const bars = toBars(data[`${asset}:1d`]);
  splits.set(asset, bars[Math.floor(bars.length * 0.7)].time);
}
const filters: { id: string; keep: (t: Trade) => boolean }[] = [
  { id: "no-filter", keep: () => true },
  { id: "skip-range", keep: (t) => t.state !== "range" },
  { id: "skip-high-vol", keep: (t) => t.atrPctRank < 0.75 },
  { id: "skip-far-ema", keep: (t) => Math.abs(t.distEma200Atr) < 3 },
  { id: "skip-narrow-channel", keep: (t) => t.rangeWidthAtr >= 1.5 },
  { id: "skip-big-prior-move", keep: (t) => Math.abs(t.moveBeforeAtr) < 2 },
  { id: "range+vol", keep: (t) => t.state !== "range" && t.atrPctRank < 0.75 },
];
for (const f of filters) {
  const kept = all.filter(f.keep);
  const is = kept.filter((t) => t.t < (splits.get(t.asset) ?? 0));
  const oos = kept.filter((t) => t.t >= (splits.get(t.asset) ?? 0));
  const gi = groupStats(is);
  const go = groupStats(oos);
  const g = groupStats(kept);
  console.log(
    `${f.id.padEnd(20)} kept=${String(g.n).padStart(3)}/${all.length} win=${g.win}% net=${g.net}R | IS ${gi.net}R (${gi.n}) | OOS ${go.net}R (${go.n})`,
  );
}
