/**
 * Stage 1 follow-up — does standing down in the range regime actually pay?
 *
 * For each asset and live strategy: base vs "skip range" vs "trend states only",
 * in-sample and out-of-sample separately, with trades per year, so the decision
 * is made on both halves and on how many trades survive.
 */
import { readFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;
const WINDOW = 400;
const BPS: Record<string, number> = { BTC: 8, ETH: 8, XAU: 2.5 };

const ema = (v: number[], n: number) => {
  const a = 2 / (n + 1);
  const o = [v.slice(0, n).reduce((x, y) => x + y, 0) / n];
  for (let i = n; i < v.length; i += 1) o.push(a * v[i] + (1 - a) * o[o.length - 1]);
  return o;
};
const atrSeries = (rows: Raw[], n = 14) => {
  const tr: number[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    tr.push(Math.max(rows[i].high, rows[i - 1].close) - Math.min(rows[i].low, rows[i - 1].close));
  }
  const a = 1 / n;
  let p = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  const o = [p];
  for (let i = n; i < tr.length; i += 1) {
    p = a * tr[i] + (1 - a) * p;
    o.push(p);
  }
  return o;
};
function adx(rows: Raw[], n = 14): number[] {
  const out: number[] = [];
  let trS = 0;
  let dmPS = 0;
  let dmMS = 0;
  const dxs: number[] = [];
  let adxVal = NaN;
  for (let i = 1; i < rows.length; i += 1) {
    const up = rows[i].high - rows[i - 1].high;
    const dn = rows[i - 1].low - rows[i].low;
    const dmP = up > dn && up > 0 ? up : 0;
    const dmM = dn > up && dn > 0 ? dn : 0;
    const tr = Math.max(rows[i].high, rows[i - 1].close) - Math.min(rows[i].low, rows[i - 1].close);
    if (i <= n) {
      trS += tr;
      dmPS += dmP;
      dmMS += dmM;
      if (i === n) {
        const diP = (100 * dmPS) / trS;
        const diM = (100 * dmMS) / trS;
        dxs.push((100 * Math.abs(diP - diM)) / (diP + diM || 1));
      }
      continue;
    }
    trS = trS - trS / n + tr;
    dmPS = dmPS - dmPS / n + dmP;
    dmMS = dmMS - dmMS / n + dmM;
    const diP = (100 * dmPS) / trS;
    const diM = (100 * dmMS) / trS;
    const dx = (100 * Math.abs(diP - diM)) / (diP + diM || 1);
    dxs.push(dx);
    if (dxs.length === n) adxVal = dxs.reduce((a, b) => a + b, 0) / n;
    else if (dxs.length > n) adxVal = (adxVal * (n - 1) + dx) / n;
    out.push(adxVal);
  }
  return out;
}
const efficiency = (closes: number[], i: number, n = 20) => {
  if (i < n) return NaN;
  let path = 0;
  for (let k = i - n + 1; k <= i; k += 1) path += Math.abs(closes[k] - closes[k - 1]);
  return path > 0 ? Math.abs(closes[i] - closes[i - n]) / path : NaN;
};

type Regime = "trend-up" | "trend-down" | "range" | "vol-expansion";
type Trade = { t: number; net: number; regime: Regime };

function collect(rows: Raw[], frame: number, strategyId: string, exitChannel: boolean, asset: string, allow: (r: Regime) => boolean) {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy || rows.length < 300) return [] as Trade[];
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
  const closes = rows.map((r) => r.close);
  const atr = atrSeries(rows);
  const adxs = adx(rows);
  const e200 = closes.length > 220 ? ema(closes, 200) : [];
  const bps = BPS[asset] ?? 8;
  const out: Trade[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number } | null = null;

  const regimeAt = (i: number): Regime => {
    const a = atr[i - 14];
    const hist: number[] = [];
    for (let k = Math.max(0, i - 250); k < i; k += 1) {
      const ak = atr[k - 14];
      if (Number.isFinite(ak) && ak > 0 && closes[k] > 0) hist.push(ak / closes[k]);
    }
    const rank = hist.length >= 60 && Number.isFinite(a) ? hist.filter((x) => x < a / closes[i]).length / hist.length : NaN;
    const ad = adxs[i - 15];
    const er = efficiency(closes, i, 20);
    const e = e200[i - 200];
    const ePrev = e200[i - 220];
    const slope = Number.isFinite(e) && Number.isFinite(ePrev) && Number.isFinite(a) && a > 0 ? (e - ePrev) / a : NaN;
    if (Number.isFinite(rank) && rank > 0.8) return "vol-expansion";
    if (Number.isFinite(ad) && ad >= 20 && Number.isFinite(er) && er >= 0.3 && Number.isFinite(slope) && Math.abs(slope) > 0.2)
      return slope > 0 ? "trend-up" : "trend-down";
    return "range";
  };

  for (let i = strategy.minBars; i < rows.length - 1; i += 1) {
    const r = rows[i];
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? r.low <= pos.stop : r.high >= pos.stop;
      const targetHit = long ? r.high >= pos.target : r.low <= pos.target;
      let ruleExit = false;
      if (exitChannel && i >= 21) {
        const w = rows.slice(i - 20, i);
        ruleExit = long ? r.close < Math.min(...w.map((x) => x.low)) : r.close > Math.max(...w.map((x) => x.high));
      }
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        if (stopHit) {
          const g = long ? r.open < pos.stop : r.open > pos.stop;
          exit = g ? r.open : pos.stop;
        } else if (ruleExit && !targetHit) exit = r.close;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        out.push({ t: pos.t, net: gross - (pos.entry * bps) / 10000 / pos.risk, regime: regimeAt(pos.idx) });
        pos = null;
      }
      continue;
    }
    const plan = strategy.plan(bars.slice(Math.max(0, i + 1 - WINDOW), i + 1), frame, { asset });
    if (!plan) continue;
    if (!allow(regimeAt(i))) continue;
    const next = rows[i + 1];
    const entry = next.open;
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
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const years = (rows: Raw[]) => (rows[rows.length - 1].time - rows[0].time) / (365 * 86400);

const cases = [
  { asset: "BTC", rows: D["BTC:1d"], id: "TURTLE55-v1", exit: true },
  { asset: "BTC", rows: D["BTC:1d"], id: "TURTLE55-2R-v1", exit: false },
  { asset: "BTC", rows: D["BTC:1d"], id: "DONCHIAN20x10-VOLREGIME-v1", exit: false },
  { asset: "ETH", rows: D["ETH:1d"], id: "TURTLE55-v1", exit: true },
  { asset: "XAU", rows: D["XAU:1d"], id: "TURTLE55-v1", exit: true },
  { asset: "XAU", rows: D["XAU:1d"], id: "DONCHIAN20x10-VOLREGIME-v1", exit: false },
];

const variants: { id: string; allow: (r: Regime) => boolean }[] = [
  { id: "الأساس", allow: () => true },
  { id: "بدون عرضي", allow: (r) => r !== "range" },
  { id: "ترند بس", allow: (r) => r === "trend-up" || r === "trend-down" },
  { id: "بدون انفجار", allow: (r) => r !== "vol-expansion" },
];

console.log("=== المرحلة ١ (تكملة): هل الوقوف في الحالة العرضية بيدفع؟");
for (const c of cases) {
  const cut = c.rows[Math.floor(c.rows.length * 0.7)].time;
  const yr = years(c.rows);
  console.log(`\n${c.asset} · ${c.id}`);
  for (const v of variants) {
    const ts = collect(c.rows, 1440, c.id, c.exit, c.asset, v.allow);
    if (!ts.length) {
      console.log(`   ${v.id}: مفيش صفقات`);
      continue;
    }
    const net = ts.map((t) => t.net);
    const is = ts.filter((t) => t.t < cut).map((t) => t.net);
    const oos = ts.filter((t) => t.t >= cut).map((t) => t.net);
    const t = net.length > 1 && sd(net) > 0 ? mean(net) / (sd(net) / Math.sqrt(net.length)) : 0;
    console.log(
      `   ${v.id.padEnd(11)} n=${String(net.length).padStart(3)} (${(net.length / yr).toFixed(1)}/سنة) win=${((100 * net.filter((x) => x > 0).length) / net.length).toFixed(0)}% net=${mean(net).toFixed(3)}R t=${t.toFixed(2)} | تدريب ${mean(is).toFixed(3)}(${is.length}) اختبار ${mean(oos).toFixed(3)}(${oos.length})`,
    );
  }
}
