/**
 * Bitcoin-only study.
 *  A) what separates winning from losing BTC trades (daily and 4h)
 *  B) channel length / stop width / exit style grid, in-sample and out-of-sample
 *  C) the same grid at double the cost, so a thin edge cannot hide
 *
 * Cost: Exness Standard has no commission on BTCUSD and charges the floating
 * spread only, so the base case is 8bps round trip (spread ~6bps + 2bps slip),
 * with a 2x stress at 16bps.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;
const H = JSON.parse(readFileSync("data/universe-hourly.json", "utf8")) as Record<string, Raw[]>;
const BPS = 8;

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

const atr = (rows: Raw[], n = 14) => {
  const tr: number[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const h = rows[i].high;
    const l = rows[i].low;
    const pc = rows[i - 1].close;
    tr.push(Math.max(h, pc) - Math.min(l, pc));
  }
  const a = 1 / n;
  let p = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  const o = [p];
  for (let i = n; i < tr.length; i += 1) {
    p = a * tr[i] + (1 - a) * p;
    o.push(p);
  }
  return o; // o[k] = ATR at row k+14
};
const ema = (v: number[], n: number) => {
  const a = 2 / (n + 1);
  const o = [v.slice(0, n).reduce((x, y) => x + y, 0) / n];
  for (let i = n; i < v.length; i += 1) o.push(a * v[i] + (1 - a) * o[o.length - 1]);
  return o; // o[k] = EMA at index k+n-1
};

type Trade = {
  t: number;
  side: "BUY" | "SELL";
  entry: number;
  exit: number;
  net: number;
  gross: number;
  barsHeld: number;
  outcome: string;
  extensionAtr: number;
  atrRank: number;
  distEma200: number;
  state: string;
};

type Cfg = {
  entryN: number;
  exitN: number;
  stopK: number;
  exit: "channel" | "2r" | "trail1.5" | "trail3";
};

function simulate(rows: Raw[], cfg: Cfg, bps = BPS): Trade[] {
  const a = atr(rows);
  const closes = rows.map((r) => r.close);
  const e200 = closes.length > 200 ? ema(closes, 200) : [];
  const out: Trade[] = [];
  const atrAt = (i: number) => a[i - 14];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; t: number; idx: number; best: number; trailed: boolean } | null = null;
  const minBars = Math.max(cfg.entryN + 2, 220);

  for (let i = minBars; i < rows.length - 1; i += 1) {
    const r = rows[i];
    if (pos) {
      const long = pos.side === "BUY";
      // trailing: after 1R, trail the stop behind the best close by stopK*ATR
      if (cfg.exit.startsWith("trail")) {
        const mult = cfg.exit === "trail1.5" ? 1.5 : 3;
        const at = atrAt(i);
        const r1 = pos.entry + (long ? pos.risk : -pos.risk);
        if (Number.isFinite(at) && at > 0 && (long ? r.high >= r1 : r.low <= r1)) {
          pos.trailed = true;
          pos.best = long ? Math.max(pos.best, r.close) : Math.min(pos.best, r.close);
          const next = long ? pos.best - mult * at : pos.best + mult * at;
          pos.stop = long ? Math.max(pos.stop, next) : Math.min(pos.stop, next);
        }
      }
      const stopHit = long ? r.low <= pos.stop : r.high >= pos.stop;
      let ruleExit = false;
      if (cfg.exit === "channel" && i >= cfg.exitN + 1) {
        const w = rows.slice(i - cfg.exitN, i);
        ruleExit = long ? r.close < Math.min(...w.map((x) => x.low)) : r.close > Math.max(...w.map((x) => x.high));
      }
      const target = long ? pos.entry + 2 * pos.risk : pos.entry - 2 * pos.risk;
      const targetHit = cfg.exit === "2r" && (long ? r.high >= target : r.low <= target);
      if (stopHit || ruleExit || targetHit) {
        let exit = r.close;
        let outcome = "channel";
        if (stopHit) {
          const gapped = long ? r.open < pos.stop : r.open > pos.stop;
          exit = gapped ? r.open : pos.stop;
          outcome = gapped ? "gap-stop" : "stop";
        } else if (targetHit) {
          exit = target;
          outcome = "target";
        }
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        const cost = (pos.entry * bps) / 10000 / pos.risk;
        const w = rows.slice(Math.max(0, i - 250), i);
        const ar: number[] = [];
        for (let k = Math.max(0, i - 250); k < i; k += 1) {
          const ak = atrAt(k);
          if (Number.isFinite(ak) && ak > 0 && closes[k] > 0) ar.push(ak / closes[k]);
        }
        const curAtr = atrAt(i - 1);
        const rank = ar.length >= 60 && Number.isFinite(curAtr) ? ar.filter((x) => x < curAtr / closes[i - 1]).length / ar.length : NaN;
        const e = e200[i - 200];
        const ePrev = e200[i - 220];
        const slope = Number.isFinite(e) && Number.isFinite(ePrev) && Number.isFinite(curAtr) && curAtr > 0 ? (e - ePrev) / curAtr : NaN;
        out.push({
          t: pos.t,
          side: pos.side,
          entry: pos.entry,
          exit,
          gross,
          net: gross - cost,
          barsHeld: i - pos.idx,
          outcome,
          extensionAtr: NaN,
          atrRank: rank,
          distEma200: Number.isFinite(e) && Number.isFinite(curAtr) && curAtr > 0 ? (closes[i - 1] - e) / curAtr : NaN,
          state: Number.isFinite(slope) && slope > 0.5 ? "trend-up" : Number.isFinite(slope) && slope < -0.5 ? "trend-down" : "range",
        });
        void w;
        pos = null;
        continue;
      }
      continue;
    }
    const w = rows.slice(i - cfg.entryN, i); // prior bars only: a close can never beat its own high
    const hi = Math.max(...w.map((x) => x.high));
    const lo = Math.min(...w.map((x) => x.low));
    const at = atrAt(i);
    if (!Number.isFinite(at) || at <= 0) continue;
    let side: "BUY" | "SELL" | null = null;
    let ext = NaN;
    if (r.close > hi) {
      side = "BUY";
      ext = (r.close - hi) / at;
    } else if (r.close < lo) {
      side = "SELL";
      ext = (lo - r.close) / at;
    }
    if (!side) continue;
    const next = rows[i + 1];
    const entry = next.open;
    const risk = cfg.stopK * at;
    if (!(risk > 0)) continue;
    pos = {
      side,
      entry,
      risk,
      stop: side === "BUY" ? entry - risk : entry + risk,
      t: next.time,
      idx: i + 1,
      best: entry,
      trailed: false,
    };
    // remember extension on the trade row: stash on a parallel map keyed by entry time
    extMap.set(`${next.time}`, ext);
  }
  for (const tr of out) if (extMap.has(`${tr.t}`)) tr.extensionAtr = extMap.get(`${tr.t}`)!;
  return out;
}
const extMap = new Map<string, number>();

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const stat = (ts: Trade[], cut: number) => {
  const net = ts.map((t) => t.net);
  const is = ts.filter((t) => t.t < cut).map((t) => t.net);
  const oos = ts.filter((t) => t.t >= cut).map((t) => t.net);
  const m = mean(net);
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
};

const frames = [
  { name: "1d", rows: D["BTC:1d"], perYear: 365 },
  { name: "4h", rows: aggregate(H["BTC-USD"], 14400), perYear: 365 * 6 },
];
const yearsOf = (rows: Raw[]) => (rows[rows.length - 1].time - rows[0].time) / (365 * 86400);

/* ---- A) anatomy on the live settings ---- */
console.log("=== A) BTC trade anatomy (TURTLE 55/20 + cap85, stop 2 ATR, channel exit)");
for (const f of frames) {
  extMap.clear();
  const ts = simulate(f.rows, { entryN: 55, exitN: 20, stopK: 2, exit: "channel" });
  const cut = f.rows[Math.floor(f.rows.length * 0.7)].time;
  const st = stat(ts, cut);
  const losers = ts.filter((t) => t.net < 0);
  const winners = ts.filter((t) => t.net >= 0);
  console.log(
    `\nBTC ${f.name}: n=${st.n} win=${st.win}% net=${st.netR}R (${(st.n / yearsOf(f.rows)).toFixed(1)}/سنة) IS ${st.isR} OOS ${st.oosR} | losers ${losers.length} avg ${mean(losers.map((t) => t.net)).toFixed(2)}R held ${mean(losers.map((t) => t.barsHeld)).toFixed(1)} | winners avg ${mean(winners.map((t) => t.net)).toFixed(2)}R held ${mean(winners.map((t) => t.barsHeld)).toFixed(1)}`,
  );
  const bucket = (label: string, keep: (t: Trade) => boolean) => {
    const b = ts.filter(keep);
    if (!b.length) return;
    console.log(`   ${label.padEnd(22)} n=${String(b.length).padStart(3)} win=${((100 * b.filter((t) => t.net > 0).length) / b.length).toFixed(0)}% net=${mean(b.map((t) => t.net)).toFixed(2)}R`);
  };
  for (const s of ["BUY", "SELL"] as const) bucket(`side ${s}`, (t) => t.side === s);
  for (const s of ["trend-up", "trend-down", "range"]) bucket(`state ${s}`, (t) => t.state === s);
  for (const [lo, hi] of [[-9, 0], [0, 0.5], [0.5, 1.5], [1.5, 9]]) bucket(`extension ${lo}..${hi}`, (t) => t.extensionAtr >= lo && t.extensionAtr < hi);
  for (const [lo, hi] of [[0, 0.5], [0.5, 0.75], [0.75, 1.01]]) bucket(`atrRank ${lo}-${hi}`, (t) => t.atrRank >= lo && t.atrRank < hi);
  for (const [lo, hi] of [[-99, -2], [-2, 0], [0, 2], [2, 99]]) bucket(`distEMA200 ${lo}..${hi}`, (t) => t.distEma200 >= lo && t.distEma200 < hi);
  for (const [lo, hi] of [[0, 5], [5, 20], [20, 999]]) bucket(`barsHeld ${lo}-${hi}`, (t) => t.barsHeld >= lo && t.barsHeld < hi);
  const oc = new Map<string, number>();
  for (const t of ts) oc.set(t.outcome, (oc.get(t.outcome) ?? 0) + 1);
  console.log(`   outcomes: ${[...oc.entries()].map(([k, v]) => `${k}:${v}`).join(" ")}`);
}

/* ---- B/C) parameter grid ---- */
console.log("\n=== B) BTC grid: channel / stop / exit (net, IS/OOS, and 2x cost)");
const rows: Record<string, unknown>[] = [];
for (const f of frames) {
  const cut = f.rows[Math.floor(f.rows.length * 0.7)].time;
  const years = yearsOf(f.rows);
  for (const [entryN, exitN] of [[20, 10], [30, 15], [55, 20], [100, 50]]) {
    for (const stopK of [1.5, 2, 3]) {
      for (const exit of ["channel", "2r", "trail1.5", "trail3"] as const) {
        extMap.clear();
        const cfg = { entryN, exitN, stopK, exit };
        const ts = simulate(f.rows, cfg);
        const st = stat(ts, cut);
        if (!st.n) continue;
        extMap.clear();
        const stress = stat(simulate(f.rows, cfg, BPS * 2), cut);
        const perYear = +(st.n / years).toFixed(1);
        const pass = st.n >= 20 && st.netR >= 0.15 && st.isR > 0 && st.oosR > 0 && st.t >= 1.5 && stress.netR > 0;
        rows.push({ frame: f.name, entryN, exitN, stopK, exit, perYear, ...st, stressNetR: stress.netR, pass });
        console.log(
          `${f.name} ${entryN}/${exitN} stop${stopK} ${exit.padEnd(8)} n=${String(st.n).padStart(3)} (${String(perYear).padStart(5)}/سنة) win=${String(st.win).padStart(5)}% net=${String(st.netR).padStart(6)}R t=${String(st.t).padStart(5)} | IS ${String(st.isR).padStart(6)}(${String(st.isN).padStart(3)}) OOS ${String(st.oosR).padStart(6)}(${String(st.oosN).padStart(3)}) | x2 ${String(stress.netR).padStart(6)}R${pass ? "  <= PASS" : ""}`,
        );
      }
    }
  }
}
writeFileSync("data/btc-study.json", JSON.stringify(rows, null, 1));
const best = [...rows].filter((r) => r.pass).sort((a, b) => (b.netR as number) - (a.netR as number));
console.log(`\n=== pass ${best.length}`);
for (const b of best.slice(0, 12)) console.log(`  ${b.frame} ${b.entryN}/${b.exitN} stop${b.stopK} ${b.exit} net=${b.netR}R n=${b.n} (${b.perYear}/y) IS=${b.isR} OOS=${b.oosR} t=${b.t}`);
