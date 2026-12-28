/**
 * Re-measure every candidate row through the engine code path at the broker's
 * own cost (Exness: BTC/ETH/BNB 8bps, XAU 2.5bps), so the numbers on screen and
 * the COST_TO_RISK gate use the same basis. Sources keep their research-log tag.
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

function measure(rows: R[], asset: string, frame: number, strategyId: string, exitChannel: boolean) {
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
        ruleExit = long ? c < Math.min(...ch.map((x) => +x.low)) : c > Math.max(...ch.map((x) => +x.high));
      }
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        if (stopHit) {
          const gapped = long ? o < pos.stop : o > pos.stop;
          exit = gapped ? o : pos.stop;
        } else if (ruleExit && !targetHit) exit = c;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        trades.push({ t: pos.t, gross, net: gross - (pos.entry * bps) / 10000 / pos.risk });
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
      idx: i + 1,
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
    dd = Math.max(dd, peak - eq);
  }
  const win = net.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const loss = Math.abs(net.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  return {
    strategy: strategyId,
    grossR: +mean(trades.map((x) => x.gross)).toFixed(3),
    netR: +mean(net).toFixed(3),
    trades: net.length,
    winRate: net.length ? +((100 * net.filter((x) => x > 0).length) / net.length).toFixed(1) : 0,
    profitFactor: loss > 0 ? +(win / loss).toFixed(2) : 0,
    maxDrawdownR: +dd.toFixed(2),
    tStat: net.length > 1 && sd(net) > 0 ? +(mean(net) / (sd(net) / Math.sqrt(net.length))).toFixed(2) : 0,
    oosTrades: oos.length,
    oosNetR: +mean(oos).toFixed(3),
    isNetR: +mean(is).toFixed(3),
    asset,
    frame,
    period: `${new Date(rows[0].time * 1000).toISOString().slice(0, 10)}..${new Date(rows[rows.length - 1].time * 1000).toISOString().slice(0, 10)}`,
  };
}

const plan = [
  { asset: "BTC", frame: 1440, id: "TURTLE55-v1", exit: true, rows: D["BTC:1d"], exp: "EXP-016", note: "Yahoo BTC-USD daily 5y, Exness 8bps" },
  { asset: "BTC", frame: 1440, id: "TURTLE55-2R-v1", exit: false, rows: D["BTC:1d"], exp: "EXP-016", note: "Yahoo BTC-USD daily 5y, Exness 8bps" },
  { asset: "ETH", frame: 1440, id: "TURTLE55-v1", exit: true, rows: D["ETH:1d"], exp: "EXP-007", note: "Yahoo ETH-USD daily 5y, Exness 8bps" },
  { asset: "XAU", frame: 1440, id: "TURTLE55-v1", exit: true, rows: D["XAU:1d"], exp: "EXP-008", note: "Yahoo GC=F daily 5y (PAXG cross-check), Exness 2.5bps" },
  { asset: "XAU", frame: 1440, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: D["XAU:1d"], exp: "EXP-005", note: "Yahoo GC=F daily 5y, Exness 2.5bps" },
  { asset: "BTC", frame: 1440, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: D["BTC:1d"], exp: "EXP-005", note: "Yahoo BTC-USD daily 5y, Exness 8bps" },
  { asset: "ETH", frame: 1440, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: D["ETH:1d"], exp: "EXP-005", note: "Yahoo ETH-USD daily 5y, Exness 8bps" },
  { asset: "BNB", frame: 1440, id: "DONCHIAN20x10-v1", exit: false, rows: U["BNB-USD"], exp: "EXP-009", note: "Yahoo BNB-USD daily 5y, Exness 8bps" },
  { asset: "XAU", frame: 240, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: aggregate(H["GC=F"], 14400), exp: "EXP-011", note: "Yahoo GC=F 4h 2y, Exness 2.5bps" },
  { asset: "XAU", frame: 60, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, rows: H["GC=F"], exp: "EXP-011", note: "Yahoo GC=F 1h 2y, Exness 2.5bps" },
];

const out: Record<string, unknown>[] = [];
for (const p of plan) {
  const m = measure(p.rows, p.asset, p.frame, p.id, p.exit);
  if (!m) {
    console.log("skip", p.asset, p.id, p.frame);
    continue;
  }
  const candidate = m.trades >= 15 && m.netR > 0 && m.oosNetR > 0;
  out.push({
    ...m,
    source: `[${p.exp}] ${p.note}, taker+engine code path`,
    certified: false,
    candidate,
    testedAt: new Date().toISOString().slice(0, 10),
    experiment: p.exp,
  });
  console.log(
    `${m.asset.padEnd(4)} ${String(m.frame).padStart(4)} ${m.strategy.padEnd(28)} n=${String(m.trades).padStart(3)} win=${String(m.winRate).padStart(5)}% net=${String(m.netR).padStart(6)}R PF=${String(m.profitFactor).padStart(4)} DD=${String(m.maxDrawdownR).padStart(5)} t=${String(m.tStat).padStart(5)} | IS ${String(m.isNetR).padStart(6)} OOS ${String(m.oosNetR).padStart(6)}(${m.oosTrades}) cand=${candidate}`,
  );
}

const path = "src/engine/stats.json";
const existing = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[];
const keys = new Set(out.map((r) => `${r.strategy}|${r.asset}|${r.frame}`));
const kept = existing.filter((r) => !keys.has(`${r.strategy}|${r.asset}|${r.frame}`));
writeFileSync(path, JSON.stringify([...out, ...kept], null, 1));
console.log(`stats.json: ${out.length} updated, ${kept.length} kept`);
