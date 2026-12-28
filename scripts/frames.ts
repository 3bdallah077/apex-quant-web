/**
 * Frame test at a retail broker's cost (Exness-like), because the cost that
 * killed the hourly frame in earlier tests was the crypto exchange's 58bps.
 * Every market is run on 1h, on 4h built from the same 1h bars, and on daily
 * built from the same window, so the three frames are compared on equal data.
 * Each frame is also run at double the cost so a thin edge cannot hide.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const H = JSON.parse(readFileSync("data/universe-hourly.json", "utf8")) as Record<string, Raw[]>;
const WINDOW = 400;

const MARKETS: { sym: string; label: string; bps: number }[] = [
  { sym: "^GSPC", label: "US500", bps: 2.5 },
  { sym: "^NDX", label: "NAS100", bps: 2.5 },
  { sym: "^GDAXI", label: "DAX", bps: 2.5 },
  { sym: "^FTSE", label: "FTSE", bps: 2.5 },
  { sym: "^N225", label: "Nikkei", bps: 3 },
  { sym: "GC=F", label: "XAU", bps: 2.5 },
  { sym: "SI=F", label: "XAG", bps: 4 },
  { sym: "HG=F", label: "Copper", bps: 3 },
  { sym: "CL=F", label: "WTI", bps: 4 },
  { sym: "BZ=F", label: "Brent", bps: 4 },
  { sym: "NG=F", label: "NatGas", bps: 6 },
  { sym: "EURUSD=X", label: "EURUSD", bps: 1.5 },
  { sym: "GBPUSD=X", label: "GBPUSD", bps: 1.5 },
  { sym: "JPY=X", label: "USDJPY", bps: 1.5 },
  { sym: "AUDUSD=X", label: "AUDUSD", bps: 1.5 },
  { sym: "USDCAD=X", label: "USDCAD", bps: 1.5 },
  { sym: "USDCHF=X", label: "USDCHF", bps: 1.5 },
  { sym: "BTC-USD", label: "BTC", bps: 15 },
  { sym: "ETH-USD", label: "ETH", bps: 15 },
  { sym: "SOL-USD", label: "SOL", bps: 15 },
  { sym: "XRP-USD", label: "XRP", bps: 15 },
  { sym: "ADA-USD", label: "ADA", bps: 15 },
  { sym: "BNB-USD", label: "BNB", bps: 15 },
];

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

function toBars(rows: Raw[], frame: number): Bar[] {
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

type Trade = { t: number; net: number; gross: number };

function run(rows: Raw[], frame: number, strategyId: string, exitChannel: boolean, bps: number): Trade[] {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy || rows.length < strategy.minBars + 30) return [];
  const bars = toBars(rows, frame);
  const realT = rows.map((r) => r.time);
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
        const cost = (pos.entry * bps) / 10000 / pos.risk;
        out.push({ t: pos.t, net: gross - cost, gross });
        pos = null;
        continue;
      }
      continue;
    }
    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = strategy.plan(window, frame, { asset: "UNIVERSE" });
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
  const is = ts.filter((t) => t.t < cut).map((t) => t.net);
  const oos = ts.filter((t) => t.t >= cut).map((t) => t.net);
  return {
    n: net.length,
    win: net.length ? +((100 * net.filter((x) => x > 0).length) / net.length).toFixed(1) : 0,
    netR: +m.toFixed(3),
    grossR: +mean(ts.map((t) => t.gross)).toFixed(3),
    t: net.length > 1 && sd(net) > 0 ? +(m / (sd(net) / Math.sqrt(net.length))).toFixed(2) : 0,
    isR: +mean(is).toFixed(3),
    isN: is.length,
    oosR: +mean(oos).toFixed(3),
    oosN: oos.length,
  };
}

const frames = [
  { name: "1h", secs: 3600, frame: 60 },
  { name: "4h", secs: 14400, frame: 240 },
  { name: "1d", secs: 86400, frame: 1440 },
];
const strategies = [
  { id: "TURTLE55-v1", exit: true, tag: "TURTLE" },
  { id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, tag: "DONCH" },
];

const out: Record<string, unknown>[] = [];
console.log("=== frames at broker cost (Exness-like), same 2y window for all three");
for (const m of MARKETS) {
  const hourly = H[m.sym];
  if (!hourly?.length) {
    console.log("missing", m.sym);
    continue;
  }
  const years = (hourly.at(-1)!.time - hourly[0].time) / (365 * 86400);
  for (const f of frames) {
    const rows = f.secs === 3600 ? hourly : aggregate(hourly, f.secs);
    const cut = rows[Math.floor(rows.length * 0.7)].time;
    for (const s of strategies) {
      const ts = run(rows, f.frame, s.id, s.exit, m.bps);
      const st = stats(ts, cut);
      const stress = stats(run(rows, f.frame, s.id, s.exit, m.bps * 2), cut);
      const perYear = years > 0 ? +(st.n / years).toFixed(1) : 0;
      const pass = st.n >= 20 && st.netR >= 0.1 && st.isR > 0 && st.oosR > 0 && st.t >= 1.5 && stress.netR > 0;
      out.push({ market: m.label, sym: m.sym, frame: f.name, strategy: s.id, bps: m.bps, years: +years.toFixed(2), ...st, stressNetR: stress.netR, perYear, pass });
      console.log(
        `${m.label.padEnd(7)} ${f.name.padEnd(2)} ${s.tag.padEnd(6)} n=${String(st.n).padStart(4)} (${String(perYear).padStart(5)}/سنة) win=${String(st.win).padStart(5)}% net=${String(st.netR).padStart(6)}R gross=${String(st.grossR).padStart(6)}R t=${String(st.t).padStart(5)} | IS ${String(st.isR).padStart(6)}(${String(st.isN).padStart(3)}) OOS ${String(st.oosR).padStart(6)}(${String(st.oosN).padStart(3)}) | x2 ${String(stress.netR).padStart(6)}R${pass ? "  <= PASS" : ""}`,
      );
    }
  }
}
writeFileSync("data/frames-scan.json", JSON.stringify(out, null, 1));
const passes = out.filter((r) => r.pass);
console.log(`\n=== pass ${passes.length}`);
for (const p of passes) console.log(`  ${p.market} ${p.frame} ${p.strategy} net=${p.netR}R n=${p.n} t=${p.t} perYear=${p.perYear}`);
