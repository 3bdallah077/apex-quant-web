/**
 * Stage 1 — market structure and regimes.
 *
 * Classify every bar of BTC / ETH / XAU (daily) and BTC (4h) into one of four
 * regimes with quantitative measures, then measure what the live strategies do
 * in each regime: where the system works and where it should stand down.
 *
 * Measures: ADX(14), efficiency ratio (20), EMA200 slope in ATR, realised
 * volatility percentile, ATR percentile.
 */
import { readFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;
const H = JSON.parse(readFileSync("data/universe-hourly.json", "utf8")) as Record<string, Raw[]>;
const WINDOW = 400;
const BPS: Record<string, number> = { BTC: 8, ETH: 8, XAU: 2.5 };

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
  return o; // o[k] = ATR at row k+n
};

/** Wilder ADX(14). */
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
  return out; // out[k] = ADX at row k+n+1 roughly
}

/** Efficiency ratio: net move over 20 bars / sum of absolute bar moves. */
const efficiency = (closes: number[], i: number, n = 20) => {
  if (i < n) return NaN;
  let path = 0;
  for (let k = i - n + 1; k <= i; k += 1) path += Math.abs(closes[k] - closes[k - 1]);
  return path > 0 ? Math.abs(closes[i] - closes[i - n]) / path : NaN;
};

type Regime = "trend-up" | "trend-down" | "range" | "vol-expansion";
type Trade = { t: number; net: number; regime: Regime; adx: number; er: number; atrRank: number; barsHeld: number };

function collect(
  label: string,
  rows: Raw[],
  frame: number,
  strategyId: string,
  exitChannel: boolean,
  asset: string,
): Trade[] {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy || rows.length < 300) return [];
  // continuous grid for analyze(); real clock times are not needed here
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
  const atrAt = (i: number) => atr[i - 14];
  const adxAt = (i: number) => adxs[i - 15];
  const bps = BPS[asset] ?? 8;
  const out: Trade[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number } | null = null;

  const regimeAt = (i: number): { regime: Regime; adx: number; er: number; atrRank: number } => {
    const a = atrAt(i);
    const hist: number[] = [];
    for (let k = Math.max(0, i - 250); k < i; k += 1) {
      const ak = atrAt(k);
      if (Number.isFinite(ak) && ak > 0 && closes[k] > 0) hist.push(ak / closes[k]);
    }
    const rank = hist.length >= 60 && Number.isFinite(a) && closes[i] > 0 ? hist.filter((x) => x < a / closes[i]).length / hist.length : NaN;
    const ad = adxAt(i);
    const er = efficiency(closes, i, 20);
    const e = e200[i - 200];
    const ePrev = e200[i - 220];
    const slope = Number.isFinite(e) && Number.isFinite(ePrev) && Number.isFinite(a) && a > 0 ? (e - ePrev) / a : NaN;
    let regime: Regime;
    if (Number.isFinite(rank) && rank > 0.8) regime = "vol-expansion";
    else if (Number.isFinite(ad) && ad >= 20 && Number.isFinite(er) && er >= 0.3 && Number.isFinite(slope) && Math.abs(slope) > 0.2)
      regime = slope > 0 ? "trend-up" : "trend-down";
    else regime = "range";
    return { regime, adx: ad, er, atrRank: rank };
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
        const cost = (pos.entry * bps) / 10000 / pos.risk;
        const g2 = regimeAt(pos.idx);
        out.push({ t: pos.t, net: gross - cost, regime: g2.regime, adx: g2.adx, er: g2.er, atrRank: g2.atrRank, barsHeld: i - pos.idx });
        pos = null;
      }
      continue;
    }
    const plan = strategy.plan(bars.slice(Math.max(0, i + 1 - WINDOW), i + 1), frame, { asset });
    if (!plan) continue;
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
  void label;
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const sets = [
  { label: "BTC يومي · تيرتل", rows: D["BTC:1d"], frame: 1440, id: "TURTLE55-v1", exit: true, asset: "BTC" },
  { label: "BTC يومي · تيرتل 2R", rows: D["BTC:1d"], frame: 1440, id: "TURTLE55-2R-v1", exit: false, asset: "BTC" },
  { label: "BTC يومي · دونشيان", rows: D["BTC:1d"], frame: 1440, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, asset: "BTC" },
  { label: "ETH يومي · تيرتل", rows: D["ETH:1d"], frame: 1440, id: "TURTLE55-v1", exit: true, asset: "ETH" },
  { label: "XAU يومي · تيرتل", rows: D["XAU:1d"], frame: 1440, id: "TURTLE55-v1", exit: true, asset: "XAU" },
  { label: "XAU يومي · دونشيان", rows: D["XAU:1d"], frame: 1440, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, asset: "XAU" },
  { label: "BTC 4 ساعات · دونشيان", rows: aggregate(H["BTC-USD"], 14400), frame: 240, id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, asset: "BTC" },
];

console.log("=== المرحلة ١: أداء الاستراتيجيات حسب حالة السوق (كل صف = صفقة، الحالة مقاسة عند الدخول)");
const regimeNames: Regime[] = ["trend-up", "trend-down", "range", "vol-expansion"];
const summary: Record<string, unknown>[] = [];
for (const s of sets) {
  const ts = collect(s.label, s.rows, s.frame, s.id, s.exit, s.asset);
  if (!ts.length) {
    console.log(`${s.label}: مفيش صفقات`);
    continue;
  }
  const all = mean(ts.map((t) => t.net));
  console.log(`\n${s.label}: ${ts.length} صفقة، متوسط ${all.toFixed(3)}R`);
  for (const rg of regimeNames) {
    const b = ts.filter((t) => t.regime === rg);
    if (!b.length) continue;
    const w = (100 * b.filter((t) => t.net > 0).length) / b.length;
    console.log(
      `   ${rg.padEnd(14)} n=${String(b.length).padStart(3)} (${((100 * b.length) / ts.length).toFixed(0)}% من الصفقات) win=${w.toFixed(0)}% net=${mean(b.map((t) => t.net)).toFixed(2)}R`,
    );
    summary.push({ set: s.label, regime: rg, n: b.length, win: +w.toFixed(1), netR: +mean(b.map((t) => t.net)).toFixed(3) });
  }
  // share of bars in each regime, for context
  const counts = new Map<Regime, number>();
  for (let i = 300; i < s.rows.length - 1; i += 1) {
    const a = atrSeries(s.rows);
    void a;
    break;
  }
  void counts;
}
console.log("\n=== نفس التقسيم على مستوى الشموع (نسبة الوقت في كل حالة)");
for (const s of [sets[0], sets[4], sets[6]]) {
  const rows = s.rows;
  const closes = rows.map((r) => r.close);
  const atr = atrSeries(rows);
  const adxs = adx(rows);
  const e200 = closes.length > 220 ? ema(closes, 200) : [];
  const counts: Record<string, number> = { "trend-up": 0, "trend-down": 0, range: 0, "vol-expansion": 0 };
  let total = 0;
  for (let i = 300; i < rows.length - 1; i += 1) {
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
    let rg: string;
    if (Number.isFinite(rank) && rank > 0.8) rg = "vol-expansion";
    else if (Number.isFinite(ad) && ad >= 20 && Number.isFinite(er) && er >= 0.3 && Number.isFinite(slope) && Math.abs(slope) > 0.2) rg = slope > 0 ? "trend-up" : "trend-down";
    else rg = "range";
    counts[rg] += 1;
    total += 1;
  }
  console.log(
    `${s.label}: ${Object.entries(counts)
      .map(([k, v]) => `${k} ${((100 * v) / total).toFixed(0)}%`)
      .join(" · ")}`,
  );
}
