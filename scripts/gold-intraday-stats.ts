/**
 * XAU on 4h and 1h through the engine code path, from the same Yahoo GC=F
 * hourly feed the live engine now uses, priced at the broker's gold cost.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const H = JSON.parse(readFileSync("data/universe-hourly.json", "utf8")) as Record<string, Raw[]>;
const BPS = 2.5;
const WINDOW = 400;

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
    }
  }
  return [...m.values()].sort((a, b) => a.time - b.time);
}
function toBars(rows: Raw[], frame: number): Bar[] {
  const base = rows[0].time;
  return rows.map((r, i) => ({
    time: base + i * frame * 60,
    open: String(r.open), high: String(r.high), low: String(r.low), close: String(r.close),
    volume: String(r.volume ?? 0), confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
}

function measure(rows: Raw[], frame: number, strategyId: string, exitChannel: boolean) {
  const strategy = STRATEGIES.find((s) => s.id === strategyId)!;
  const bars = toBars(rows, frame);
  const realT = rows.map((r) => r.time);
  const trades: { t: number; net: number; gross: number }[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number } | null = null;
  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i], o = +b.open, h = +b.high, l = +b.low, c = +b.close;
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
        if (stopHit) { const g = long ? o < pos.stop : o > pos.stop; exit = g ? o : pos.stop; }
        else if (ruleExit && !targetHit) exit = c;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        const cost = (pos.entry * BPS) / 10000 / pos.risk;
        trades.push({ t: pos.t, gross, net: gross - cost });
        pos = null;
        continue;
      }
      continue;
    }
    const plan = strategy.plan(bars.slice(Math.max(0, i + 1 - WINDOW), i + 1), frame, { asset: "XAU" });
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0)) continue;
    pos = { side: plan.side, entry, risk, stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk, t: realT[i + 1], idx: i + 1 };
  }
  const net = trades.map((x) => x.net);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const sd = net.length > 1 ? Math.sqrt(net.reduce((s, x) => s + (x - mean(net)) ** 2, 0) / (net.length - 1)) : 0;
  const cut = rows[Math.floor(rows.length * 0.7)].time;
  const is = trades.filter((x) => x.t < cut).map((x) => x.net);
  const oos = trades.filter((x) => x.t >= cut).map((x) => x.net);
  let eq = 0, peak = 0, dd = 0;
  for (const x of net) { eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  const win = net.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const loss = Math.abs(net.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  return {
    strategy: strategyId, grossR: +mean(trades.map((x) => x.gross)).toFixed(3), netR: +mean(net).toFixed(3),
    trades: net.length, winRate: net.length ? +((100 * net.filter((x) => x > 0).length) / net.length).toFixed(1) : 0,
    profitFactor: loss > 0 ? +(win / loss).toFixed(2) : 0, maxDrawdownR: +dd.toFixed(2),
    tStat: net.length > 1 && sd > 0 ? +(mean(net) / (sd / Math.sqrt(net.length))).toFixed(2) : 0,
    oosTrades: oos.length, oosNetR: +mean(oos).toFixed(3), isNetR: +mean(is).toFixed(3),
    period: `${new Date(rows[0].time * 1000).toISOString().slice(0, 10)}..${new Date(rows[rows.length - 1].time * 1000).toISOString().slice(0, 10)}`,
  };
}

const hourly = H["GC=F"];
const out: Record<string, unknown>[] = [];
for (const f of [
  { frame: 240, secs: 14400, note: "4 ساعات" },
  { frame: 60, secs: 3600, note: "ساعة — المكسب لكل صفقة رفيع (0.19R) والصفقات كتير" },
]) {
  const rows = f.secs === 3600 ? hourly : aggregate(hourly, f.secs);
  const m = measure(rows, f.frame, "DONCHIAN20x10-VOLREGIME-v1", false);
  const candidate = m.trades >= 15 && m.netR > 0 && m.oosNetR > 0;
  out.push({ ...m, asset: "XAU", frame: f.frame,
    source: `Yahoo GC=F ${f.note} (2y), Exness gold 2.5bps round trip, engine code path · ${f.note}`,
    certified: false, candidate, testedAt: new Date().toISOString().slice(0, 10) });
  console.log(`XAU ${f.frame} DONCH-VOL n=${m.trades} win=${m.winRate}% net=${m.netR}R PF=${m.profitFactor} DD=${m.maxDrawdownR} t=${m.tStat} IS ${m.isNetR} OOS ${m.oosNetR}(${m.oosTrades}) cand=${candidate}`);
}
const path = "src/engine/stats.json";
const existing = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[];
const keys = new Set(out.map((r) => `${r.strategy}|${r.asset}|${r.frame}`));
const kept = existing.filter((r) => !keys.has(`${r.strategy}|${r.asset}|${r.frame}`));
writeFileSync(path, JSON.stringify([...out, ...kept], null, 1));
console.log(`stats.json: ${out.length} added, ${kept.length} kept`);
