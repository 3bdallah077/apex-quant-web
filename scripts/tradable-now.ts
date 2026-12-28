/**
 * What the engine can actually trade today: only markets with a Kraken pair,
 * all at the engine's own cost model (58bps round trip, taker). Same rules as
 * the universe scan, plus the crypto volatility gate as a separate variant so
 * SOL can be judged the same way BTC and ETH were.
 */
import { readFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const uni = JSON.parse(readFileSync("data/universe.json", "utf8")) as Record<string, Raw[]>;
const yah = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;
const FRAME = 1440;
const WINDOW = 400;
const BPS = 58; // engine taker model: 26 fee + 2 slip + 1 spread, both sides
const FUNDING = 0.0003;

const MARKETS = [
  { label: "BTC", rows: yah["BTC:1d"], kraken: "XBTUSD" },
  { label: "ETH", rows: yah["ETH:1d"], kraken: "ETHUSD" },
  { label: "SOL", rows: uni["SOL-USD"], kraken: "SOLUSD" },
  { label: "BNB", rows: uni["BNB-USD"], kraken: "BNBUSD" },
  { label: "XAU", rows: yah["XAU:1d"], kraken: "PAXGUSD" },
  { label: "EUR", rows: yah["EUR:1d"], kraken: "EURUSD" },
];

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

type Trade = { t: number; net: number; gross: number };

function run(rows: Raw[], strategyId: string, exitChannel: boolean, capVol: boolean): Trade[] {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy || !rows?.length) return [];
  const bars = toBars(rows);
  const realT = rows.map((r) => r.time);
  const atr = atrSeries(bars, 14);
  const closes = bars.map((b) => +b.close);
  const out: Trade[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number } | null = null;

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
        if (stopHit) {
          const gapped = long ? o < pos.stop : o > pos.stop;
          exit = gapped ? o : pos.stop;
        } else if (ruleExit && !targetHit) exit = c;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        const cost = (pos.entry * BPS) / 10000 / pos.risk;
        const days = Math.max(0, (realT[i] - realT[pos.idx]) / 86400);
        const fund = long ? 0 : (pos.entry * FUNDING * days) / pos.risk;
        out.push({ t: pos.t, net: gross - cost - fund, gross });
        pos = null;
        continue;
      }
      continue;
    }
    // crypto volatility gate: skip entries in the top 15% ATR% of the last 250 bars
    if (capVol) {
      const atrAt = (k: number) => {
        const idx = k - 14;
        return idx >= 0 && idx < atr.length ? atr[idx] : NaN;
      };
      const a = atrAt(i);
      const hist: number[] = [];
      for (let k = Math.max(0, i - 250); k < i; k += 1) {
        const ak = atrAt(k);
        if (Number.isFinite(ak) && ak > 0 && closes[k] > 0) hist.push(ak / closes[k]);
      }
      if (Number.isFinite(a) && a > 0 && hist.length >= 100) {
        const rank = hist.filter((x) => x < a / closes[i]).length / hist.length;
        if (rank > 0.85) continue;
      }
    }
    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = strategy.plan(window, FRAME, { asset: "UNIVERSE" });
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0) || !Number.isFinite(entry)) continue;
    pos = {
      side: plan.side,
      entry,
      risk,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: realT[i + 1],
      idx: i + 1,
    };
  }
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);

function stats(ts: Trade[], cut: number) {
  const net = ts.map((t) => t.net);
  const m = mean(net);
  const isTs = ts.filter((t) => t.t < cut).map((t) => t.net);
  const oosTs = ts.filter((t) => t.t >= cut).map((t) => t.net);
  const win = net.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const loss = Math.abs(net.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const x of net) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  return {
    n: net.length,
    win: net.length ? +((100 * net.filter((x) => x > 0).length) / net.length).toFixed(1) : 0,
    netR: +m.toFixed(3),
    grossR: +mean(ts.map((t) => t.gross)).toFixed(3),
    pf: loss > 0 ? +(win / loss).toFixed(2) : 0,
    dd: +dd.toFixed(1),
    t: net.length > 1 && sd(net) > 0 ? +(m / (sd(net) / Math.sqrt(net.length))).toFixed(2) : 0,
    isR: +mean(isTs).toFixed(3),
    isN: isTs.length,
    oosR: +mean(oosTs).toFixed(3),
    oosN: oosTs.length,
  };
}

console.log("=== tradable on the current venue (Kraken), 58bps round trip, 5y daily");
for (const m of MARKETS) {
  if (!m.rows?.length) continue;
  const cut = m.rows[Math.floor(m.rows.length * 0.7)].time;
  for (const v of [
    { id: "TURTLE55-v1", exit: true, cap: false, tag: "TURTLE" },
    { id: "TURTLE55-v1", exit: true, cap: true, tag: "TURTLE+cap85" },
    { id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, cap: false, tag: "DONCH-VOL" },
    { id: "DONCHIAN20x10-v1", exit: false, cap: false, tag: "DONCH-plain" },
  ]) {
    const st = stats(run(m.rows, v.id, v.exit, v.cap), cut);
    console.log(
      `${m.label.padEnd(4)} ${v.tag.padEnd(12)} n=${String(st.n).padStart(3)} win=${String(st.win).padStart(5)}% net=${String(st.netR).padStart(6)}R gross=${String(st.grossR).padStart(6)}R PF=${String(st.pf).padStart(4)} DD=${String(st.dd).padStart(5)} t=${String(st.t).padStart(5)} | IS ${String(st.isR).padStart(6)}(${String(st.isN).padStart(2)}) OOS ${String(st.oosR).padStart(6)}(${String(st.oosN).padStart(2)})`,
    );
  }
}
