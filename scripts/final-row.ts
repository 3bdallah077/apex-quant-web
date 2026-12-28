import { readFileSync, writeFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps, volRegimeOk } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const FUNDING = 0.0003;
const WINDOW = 400;
const FRAME = 1440;
const data = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;

function toBars(rows: Raw[]): Bar[] {
  const base = rows[0].time;
  const step = FRAME * 60;
  return rows.map((r, i) => ({
    time: base + i * step,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
}
function emaSeries(v: number[], n: number) {
  const a = 2 / (n + 1);
  const o = [v.slice(0, n).reduce((x, y) => x + y, 0) / n];
  for (let i = n; i < v.length; i += 1) o.push(a * v[i] + (1 - a) * o[o.length - 1]);
  return o;
}

const st = STRATEGIES.find((s) => s.id === "DONCHIAN20x10-v1")!;
const rows: Record<string, unknown>[] = [];

for (const asset of ["XAU", "BTC", "ETH"]) {
  const bars = toBars(data[`${asset}:1d`]);
  const closes = bars.map((b) => +b.close);
  const trend = emaSeries(closes, 200);
  const costBps = roundTripBps(COSTS.taker);
  const trades: { t: number; net: number; gross: number }[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number } | null = null;

  for (let i = st.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open;
    const h = +b.high;
    const l = +b.low;
    if (pos) {
      const long = pos.side === "BUY";
      const sh = long ? l <= pos.stop : h >= pos.stop;
      const th = long ? h >= pos.target : l <= pos.target;
      if (sh || th) {
        let exit = pos.target;
        if (sh) {
          const g = long ? o < pos.stop : o > pos.stop;
          exit = g ? o : pos.stop;
        }
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        const cost = (pos.entry * costBps) / 10000 / pos.risk;
        const days = Math.max(0, (+b.time - pos.t) / 86400);
        const fund = long ? 0 : (pos.entry * FUNDING * days) / pos.risk;
        trades.push({ t: pos.t, gross, net: gross - cost - fund });
        pos = null;
        continue;
      }
      continue;
    }
    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = st.plan(window, FRAME);
    if (!plan) continue;
    const te = trend[i - 200];
    if (!Number.isFinite(te)) continue;
    if (plan.side === "BUY" && !(closes[i] > te)) continue;
    if (plan.side === "SELL" && !(closes[i] < te)) continue;
    if (!volRegimeOk(window)) continue;
    // CLV: the breakout bar must close in the top/bottom third of its range.
    const range = +b.high - +b.low;
    if (!(range > 0)) continue;
    const clv = plan.side === "BUY" ? (+b.close - +b.low) / range : (+b.high - +b.close) / range;
    if (clv < 0.65) continue;
    // Anti-extension: do not chase a breakout already far past the channel.
    const trs: number[] = [];
    for (let k = Math.max(1, i - 30); k <= i; k += 1) {
      const hh = +bars[k].high;
      const ll = +bars[k].low;
      const pc = +bars[k - 1].close;
      trs.push(Math.max(hh, pc) - Math.min(ll, pc));
    }
    const atrAvg = trs.reduce((a, b2) => a + b2, 0) / (trs.length || 1);
    const prevHigh = Math.max(...bars.slice(Math.max(0, i - 20), i).map((x) => +x.high));
    const prevLow = Math.min(...bars.slice(Math.max(0, i - 20), i).map((x) => +x.low));
    if (plan.side === "BUY" && +b.close - prevHigh > 1.0 * atrAvg) continue;
    if (plan.side === "SELL" && prevLow - +b.close > 1.0 * atrAvg) continue;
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
      t: +next.time,
    };
  }

  const net = trades.map((x) => x.net);
  const gross = trades.map((x) => x.gross);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const sd = net.length > 1 ? Math.sqrt(net.reduce((s, x) => s + (x - mean(net)) ** 2, 0) / (net.length - 1)) : 0;
  const cut = bars[Math.floor(bars.length * 0.7)].time;
  const oos = trades.filter((x) => x.t >= cut).map((x) => x.net);
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const x of net) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  const win = net.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const loss = Math.abs(net.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  const row = {
    strategy: "DONCHIAN20x10-VOLREGIME-v1",
    asset,
    frame: 1440,
    grossR: +mean(gross).toFixed(3),
    netR: +mean(net).toFixed(3),
    trades: net.length,
    winRate: net.length ? +((100 * net.filter((x) => x > 0).length) / net.length).toFixed(1) : 0,
    profitFactor: loss > 0 ? +(win / loss).toFixed(2) : 0,
    maxDrawdownR: +dd.toFixed(2),
    tStat: net.length > 1 && sd > 0 ? +(mean(net) / (sd / Math.sqrt(net.length))).toFixed(2) : 0,
    oosTrades: oos.length,
    oosNetR: +mean(oos).toFixed(3),
    period: `${new Date(+bars[0].time * 1000).toISOString().slice(0, 10)}..${new Date(+bars[bars.length - 1].time * 1000).toISOString().slice(0, 10)}`,
    source: "Yahoo Finance daily 5y (GC=F/BTC-USD/ETH-USD), taker+funding",
    certified: false,
    candidate: net.length >= 25 && mean(net) > 0 && mean(oos) > 0,
    testedAt: new Date().toISOString().slice(0, 10),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}

const path = "src/engine/stats.json";
const existing = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[];
const kept = existing.filter((r) => r.strategy !== "DONCHIAN20x10-VOLREGIME-v1");
writeFileSync(path, JSON.stringify([...rows, ...kept], null, 1));
console.log(`stats.json: ${rows.length} new rows + ${kept.length} kept`);
