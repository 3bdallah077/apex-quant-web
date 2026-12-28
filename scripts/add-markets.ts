/**
 * Two new markets for the engine, measured through the engine's own cost model
 * (58bps round trip, taker) on 5y daily:
 *   SOL — TURTLE55 (plain; the crypto volatility gate adds nothing here)
 *   BNB — plain DONCHIAN20x10 (its filtered version is negative out of sample)
 * Both are paper candidates only.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const data = JSON.parse(readFileSync("data/universe.json", "utf8")) as Record<string, Raw[]>;
const FRAME = 1440;
const WINDOW = 400;
const FUNDING = 0.0003;
const costBps = roundTripBps(COSTS.taker);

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

type Row = Record<string, unknown>;

function measure(rows: Raw[], strategyId: string, exitChannel: boolean): Row | null {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy) return null;
  const bars = toBars(rows);
  if (bars.length < strategy.minBars + 30) return null;
  const trades: { t: number; net: number; gross: number }[] = [];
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
      t: +next.time,
      idx: i + 1,
    };
  }

  const net = trades.map((x) => x.net);
  const gross = trades.map((x) => x.gross);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const sd = net.length > 1 ? Math.sqrt(net.reduce((s, x) => s + (x - mean(net)) ** 2, 0) / (net.length - 1)) : 0;
  const cut = bars[Math.floor(bars.length * 0.7)].time;
  const oos = trades.filter((x) => x.t >= cut).map((x) => x.net);
  const is = trades.filter((x) => x.t < cut).map((x) => x.net);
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
  return {
    strategy: strategyId,
    grossR: +mean(gross).toFixed(3),
    netR: +mean(net).toFixed(3),
    trades: net.length,
    winRate: net.length ? +((100 * net.filter((x) => x > 0).length) / net.length).toFixed(1) : 0,
    profitFactor: loss > 0 ? +(win / loss).toFixed(2) : 0,
    maxDrawdownR: +dd.toFixed(2),
    tStat: net.length > 1 && sd > 0 ? +(mean(net) / (sd / Math.sqrt(net.length))).toFixed(2) : 0,
    oosTrades: oos.length,
    oosNetR: +mean(oos).toFixed(3),
    isNetR: +mean(is).toFixed(3),
    period: `${new Date(rows[0].time * 1000).toISOString().slice(0, 10)}..${new Date(rows[rows.length - 1].time * 1000).toISOString().slice(0, 10)}`,
  };
}

const plan = [
  {
    asset: "SOL",
    dataKey: "SOL-USD",
    strategy: "TURTLE55-v1",
    exit: true,
    source:
      "Yahoo SOL-USD daily 5y, taker 58bps+funding, engine code path · مسح 23 سوق: +0.215R صافي، تدريب +0.139 / اختبار +0.448، t=0.94 (أضعف من الذهب وBTC، مرشح ورقي فقط)",
  },
  {
    asset: "BNB",
    dataKey: "BNB-USD",
    strategy: "DONCHIAN20x10-v1",
    exit: false,
    source:
      "Yahoo BNB-USD daily 5y, taker 58bps+funding, engine code path · مسح 23 سوق: +0.365R صافي، تدريب +0.143 / اختبار +1.153، t=1.87 (النسخة المفلترة سالبة في الاختبار)",
  },
];

const out: Row[] = [];
for (const item of plan) {
  const rows = data[item.dataKey];
  if (!rows?.length) {
    console.log("missing", item.dataKey);
    continue;
  }
  const m = measure(rows, item.strategy, item.exit);
  if (!m) continue;
  const candidate = (m.trades as number) >= 15 && (m.netR as number) > 0 && (m.oosNetR as number) > 0;
  const row = { ...m, asset: item.asset, frame: FRAME, source: item.source, certified: false, candidate, testedAt: new Date().toISOString().slice(0, 10) };
  out.push(row);
  console.log(`${item.asset} ${item.strategy} n=${m.trades} win=${m.winRate}% net=${m.netR}R PF=${m.profitFactor} DD=${m.maxDrawdownR} t=${m.tStat} IS ${m.isNetR} OOS ${m.oosNetR} (${m.oosTrades}) cand=${candidate}`);
}

const path = "src/engine/stats.json";
const existing = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[];
const keys = new Set(out.map((r) => `${r.strategy}|${r.asset}|${r.frame}`));
const kept = existing.filter((r) => !keys.has(`${r.strategy}|${r.asset}|${r.frame}`));
writeFileSync(path, JSON.stringify([...out, ...kept], null, 1));
console.log(`stats.json: ${out.length} added, ${kept.length} kept, total ${out.length + kept.length}`);
