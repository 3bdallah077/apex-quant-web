import { readFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const FUNDING = 0.0003, WINDOW = 400;
const data = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;

function toBars(rows: Raw[], frame = 1440): Bar[] {
  const base = rows[0].time, step = frame * 60;
  return rows.map((r, i) => ({ time: base + i * step, open: String(r.open), high: String(r.high), low: String(r.low), close: String(r.close), volume: String(r.volume ?? 0), confirmed: i < rows.length - 1 })) as unknown as Bar[];
}
function emaSeries(v: number[], n: number) {
  const a = 2 / (n + 1); const out = [v.slice(0, n).reduce((x, y) => x + y, 0) / n];
  for (let i = n; i < v.length; i++) out.push(a * v[i] + (1 - a) * out[out.length - 1]);
  return out;
}
function atrSeries(bars: Bar[], n = 14) {
  const tr: number[] = [];
  for (let i = 1; i < bars.length; i++) { const h = +bars[i].high, l = +bars[i].low, pc = +bars[i - 1].close; tr.push(Math.max(h, pc) - Math.min(l, pc)); }
  const a = 1 / n; let prev = tr.slice(0, n).reduce((x, y) => x + y, 0) / n; const out = [prev];
  for (let i = n; i < tr.length; i++) { prev = a * tr[i] + (1 - a) * prev; out.push(prev); }
  return out;
}
const CASES = [
  { asset: "XAU", strategy: "MACD_TREND-v1", trend: 200, volBand: true },
  { asset: "XAU", strategy: "DONCHIAN20x10-v1", volBand: true },
  { asset: "XAU", strategy: "MACD_TREND-v1", volBand: true },
  { asset: "ETH", strategy: "DONCHIAN20x10-v1", rr: 3 },
  { asset: "BTC", strategy: "DONCHIAN20x10-v1", trend: 200, volBand: true },
];
for (const c of CASES) {
  const bars = toBars(data[`${c.asset}:1d`]);
  const st = STRATEGIES.find((s) => s.id === c.strategy)!;
  const closes = bars.map((b) => +b.close);
  const te = c.trend ? emaSeries(closes, c.trend) : null;
  const atr = atrSeries(bars);
  const atrAt = (i: number) => { const k = i - 14; return k >= 0 && k < atr.length ? atr[k] : NaN; };
  const costBps = roundTripBps(COSTS.taker);
  const trades: { t: number; net: number }[] = [];
  let open: any = null;
  for (let i = st.minBars; i < bars.length - 1; i++) {
    const b = bars[i], o = +b.open, h = +b.high, l = +b.low;
    if (open) {
      const sh = open.side === "BUY" ? l <= open.stop : h >= open.stop;
      const th = open.side === "BUY" ? h >= open.target : l <= open.target;
      if (sh || th) {
        const risk = Math.abs(open.entry - open.stop) || 1;
        let exit = open.target;
        if (sh) { const g = open.side === "BUY" ? o < open.stop : o > open.stop; exit = g ? o : open.stop; }
        const gross = (open.side === "BUY" ? exit - open.entry : open.entry - exit) / risk;
        const cost = (open.entry * costBps) / 10000 / risk;
        const days = Math.max(0, (+b.time - open.t) / 86400);
        const fund = open.side === "SELL" ? (open.entry * FUNDING * days) / risk : 0;
        trades.push({ t: open.t, net: gross - cost - fund });
        open = null; continue;
      }
      continue;
    }
    const plan = st.plan(bars.slice(Math.max(0, i + 1 - WINDOW), i + 1), 1440);
    if (!plan) continue;
    if (te) { const k = i - (c.trend as number); const val = k >= 0 && k < te.length ? te[k] : NaN; if (!Number.isFinite(val)) continue; if (plan.side === "BUY" && !(closes[i] > val)) continue; if (plan.side === "SELL" && !(closes[i] < val)) continue; }
    const a = atrAt(i);
    if (c.volBand) {
      if (!Number.isFinite(a) || a <= 0) continue;
      const pct = a / closes[i]; const hist: number[] = [];
      for (let j = Math.max(0, i - 250); j < i; j++) { const aj = atrAt(j); if (Number.isFinite(aj) && aj > 0) hist.push(aj / closes[j]); }
      if (hist.length < 100) continue;
      const s = [...hist].sort((x, y) => x - y);
      if (pct < s[Math.floor(s.length * 0.1)] || pct > s[Math.floor(s.length * 0.9)]) continue;
    }
    const next = bars[i + 1], entry = +next.open;
    let risk = Math.abs(entry - plan.stop);
    if (!(risk > 0)) continue;
    const rr = c.rr ?? 2;
    open = { side: plan.side, entry, stop: plan.side === "BUY" ? entry - risk : entry + risk, target: plan.side === "BUY" ? entry + rr * risk : entry - rr * risk, t: +next.time };
  }
  const byYear: Record<string, { n: number; sum: number }> = {};
  for (const tr of trades) {
    const y = new Date(tr.t * 1000).getUTCFullYear().toString();
    byYear[y] = byYear[y] ?? { n: 0, sum: 0 };
    byYear[y].n += 1; byYear[y].sum += tr.net;
  }
  const total = trades.reduce((s, x) => s + x.net, 0);
  console.log(`${c.asset} ${c.strategy} ${JSON.stringify({ trend: c.trend, volBand: c.volBand, rr: c.rr })} | n=${trades.length} totalR=${total.toFixed(2)} avg=${(total / (trades.length || 1)).toFixed(3)}`);
  console.log("   " + Object.entries(byYear).sort().map(([y, v]) => `${y}: ${v.n}t ${v.sum >= 0 ? "+" : ""}${v.sum.toFixed(2)}R`).join(" | "));
}
