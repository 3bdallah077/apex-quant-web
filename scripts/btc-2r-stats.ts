/**
 * Measure TURTLE55-2R-v1 on BTC daily through the engine code path, and stamp
 * every stats row with the research-log entry that produced it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;
const BPS = 8;
const FRAME = 1440;

const bars = (D["BTC:1d"] ?? []).map((r, i, a) => ({
  time: r.time,
  open: String(r.open),
  high: String(r.high),
  low: String(r.low),
  close: String(r.close),
  volume: String(r.volume ?? 0),
  confirmed: i < a.length - 1,
})) as unknown as Bar[];

const strategy = STRATEGIES.find((s) => s.id === "TURTLE55-2R-v1")!;
const trades: { t: number; net: number; gross: number }[] = [];
let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number } | null = null;

for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
  const b = bars[i];
  const o = +b.open;
  const h = +b.high;
  const l = +b.low;
  if (pos) {
    const long = pos.side === "BUY";
    const stopHit = long ? l <= pos.stop : h >= pos.stop;
    const targetHit = long ? h >= pos.target : l <= pos.target;
    if (stopHit || targetHit) {
      let exit = pos.target;
      if (stopHit) {
        const g = long ? o < pos.stop : o > pos.stop;
        exit = g ? o : pos.stop;
      }
      const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
      trades.push({ t: pos.t, gross, net: gross - (pos.entry * BPS) / 10000 / pos.risk });
      pos = null;
    }
    continue;
  }
  const plan = strategy.plan(bars.slice(Math.max(0, i + 1 - 400), i + 1), FRAME, { asset: "BTC" });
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

const net = trades.map((x) => x.net);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const cut = bars[Math.floor(bars.length * 0.7)].time;
const is = trades.filter((x) => x.t < cut).map((x) => x.net);
const oos = trades.filter((x) => x.t >= cut).map((x) => x.net);
let eq = 0;
let peak = 0;
let dd = 0;
for (const x of net) {
  eq += x;
  peak = Math.max(peak, eq);
  dd = Math.max(peak - eq, dd);
}
const win = net.filter((x) => x > 0).reduce((a, b) => a + b, 0);
const loss = Math.abs(net.filter((x) => x < 0).reduce((a, b) => a + b, 0));
const row = {
  strategy: "TURTLE55-2R-v1",
  grossR: +mean(trades.map((x) => x.gross)).toFixed(3),
  netR: +mean(net).toFixed(3),
  trades: net.length,
  winRate: +((100 * net.filter((x) => x > 0).length) / net.length).toFixed(1),
  profitFactor: loss > 0 ? +(win / loss).toFixed(2) : 0,
  maxDrawdownR: +dd.toFixed(2),
  tStat: net.length > 1 && sd(net) > 0 ? +(mean(net) / (sd(net) / Math.sqrt(net.length))).toFixed(2) : 0,
  oosTrades: oos.length,
  oosNetR: +mean(oos).toFixed(3),
  isNetR: +mean(is).toFixed(3),
  asset: "BTC",
  frame: FRAME,
  period: `${new Date(bars[0].time * 1000).toISOString().slice(0, 10)}..${new Date(bars[bars.length - 1].time * 1000).toISOString().slice(0, 10)}`,
  source: "Yahoo BTC-USD daily 5y, Exness 8bps round trip, engine code path",
  certified: false,
  candidate: net.length >= 15 && mean(net) > 0 && mean(oos) > 0,
  testedAt: new Date().toISOString().slice(0, 10),
  experiment: "EXP-013",
};
console.log(
  `BTC TURTLE55-2R n=${row.trades} win=${row.winRate}% net=${row.netR}R PF=${row.profitFactor} DD=${row.maxDrawdownR} t=${row.tStat} IS ${row.isNetR} OOS ${row.oosNetR}(${row.oosTrades}) cand=${row.candidate}`,
);

// stamp every row with its research-log entry
const EXP: Record<string, string> = {
  "TURTLE55-v1|BTC|1440": "EXP-007",
  "TURTLE55-v1|ETH|1440": "EXP-007",
  "TURTLE55-v1|XAU|1440": "EXP-008",
  "DONCHIAN20x10-VOLREGIME-v1|XAU|1440": "EXP-005",
  "DONCHIAN20x10-VOLREGIME-v1|BTC|1440": "EXP-005",
  "DONCHIAN20x10-VOLREGIME-v1|ETH|1440": "EXP-005",
  "DONCHIAN20x10-VOLREGIME-v1|XAU|240": "EXP-011",
  "DONCHIAN20x10-VOLREGIME-v1|XAU|60": "EXP-011",
  "DONCHIAN20x10-v1|BNB|1440": "EXP-009",
  "TURTLE55-2R-v1|BTC|1440": "EXP-013",
};
const path = "src/engine/stats.json";
const rows = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[];
const keys = new Set(rows.map((r) => `${r.strategy}|${r.asset}|${r.frame}`));
const out = [row, ...rows.filter((r) => `${r.strategy}|${r.asset}|${r.frame}` !== "TURTLE55-2R-v1|BTC|1440")];
for (const r of out) {
  const k = `${r.strategy}|${r.asset}|${r.frame}`;
  const exp = EXP[k];
  if (exp) {
    r.experiment = exp;
    if (typeof r.source === "string" && !r.source.startsWith("[")) r.source = `[${exp}] ${r.source}`;
  }
}
writeFileSync(path, JSON.stringify(out, null, 1));
console.log(`stats.json rows=${out.length}, stamped=${out.filter((r) => r.experiment).length}, before=${keys.size}`);
