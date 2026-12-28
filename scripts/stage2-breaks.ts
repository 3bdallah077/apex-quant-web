/**
 * Stage 2 — liquidity and breakouts.
 *
 * One practical question: is there anything visible AT the breakout bar that
 * separates a breakout that holds from one that fails? Every feature below uses
 * only bars up to and including the breakout bar — no hindsight.
 *
 * Features: sweep of the opposite extreme just before the break, an earlier test
 * of the level, breakout bar range in ATR, close location, volume expansion,
 * gapped open beyond the level.
 * Outcome: whether price closed back inside the 55-bar channel within 3 bars
 * (false break), and the net R of the trade if taken.
 */
import { readFileSync, writeFileSync } from "node:fs";


type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, R[]>;
const H = JSON.parse(readFileSync("data/universe-hourly.json", "utf8")) as Record<string, R[]>;
const BPS: Record<string, number> = { BTC: 8, ETH: 8, XAU: 2.5 };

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
      cur.volume = (cur.volume ?? 0) + (r.volume ?? 0);
    }
  }
  return [...m.values()].sort((a, b) => a.time - b.time);
}

const atrSeries = (rows: R[], n = 14) => {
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

type Event = {
  t: number;
  side: "BUY" | "SELL";
  net: number;
  falseBreak: boolean;
  barsToFail: number;
  sweep: boolean;
  retest: boolean;
  rangeAtr: number;
  clv: number;
  volRatio: number;
  gapped: boolean;
  atrRank: number;
};

function events(rows: R[], asset: string): Event[] {
  const atr = atrSeries(rows);
  const closes = rows.map((r) => r.close);
  const bps = BPS[asset] ?? 8;
  const out: Event[] = [];
  for (let i = 60; i < rows.length - 2; i += 1) {
    const a = atr[i - 14];
    if (!Number.isFinite(a) || a <= 0) continue;
    const win = rows.slice(i - 55, i);
    const hi55 = Math.max(...win.map((x) => x.high));
    const lo55 = Math.min(...win.map((x) => x.low));
    const bar = rows[i];
    const side: "BUY" | "SELL" | null = bar.close > hi55 ? "BUY" : bar.close < lo55 ? "SELL" : null;
    if (!side) continue;
    const level = side === "BUY" ? hi55 : lo55;
    // false break: price closes back inside the channel within 3 bars
    let falseBreak = false;
    let barsToFail = 99;
    for (let k = 1; k <= 3 && i + k < rows.length; k += 1) {
      const c = rows[i + k].close;
      if (side === "BUY" ? c < level : c > level) {
        falseBreak = true;
        barsToFail = k;
        break;
      }
    }
    // sweep: the 3 bars before the break took out the opposite 20-bar extreme
    const prior = rows.slice(Math.max(0, i - 23), Math.max(0, i - 2));
    const oppExtreme = side === "BUY" ? Math.min(...prior.map((x) => x.low)) : Math.max(...prior.map((x) => x.high));
    const recent = rows.slice(Math.max(0, i - 2), i + 1);
    const sweep =
      side === "BUY"
        ? Math.min(...recent.map((x) => x.low)) < oppExtreme && bar.close > oppExtreme
        : Math.max(...recent.map((x) => x.high)) > oppExtreme && bar.close < oppExtreme;
    // retest: price came within a quarter ATR of the level in the last 5 bars without closing beyond it
    const near = rows.slice(Math.max(0, i - 5), i);
    const retest = near.some((x) => Math.abs((side === "BUY" ? x.high : x.low) - level) <= 0.25 * a);
    const rangeAtr = (bar.high - bar.low) / a;
    const clv = bar.high > bar.low ? (side === "BUY" ? (bar.close - bar.low) / (bar.high - bar.low) : (bar.high - bar.close) / (bar.high - bar.low)) : NaN;
    const volWin = rows.slice(Math.max(0, i - 20), i).map((x) => x.volume ?? 0);
    const avgVol = volWin.reduce((x, y) => x + y, 0) / Math.max(1, volWin.length);
    const volRatio = avgVol > 0 ? (bar.volume ?? 0) / avgVol : NaN;
    const gapped = side === "BUY" ? bar.open > level : bar.open < level;
    const hist: number[] = [];
    for (let k = Math.max(0, i - 250); k < i; k += 1) {
      const ak = atr[k - 14];
      if (Number.isFinite(ak) && ak > 0 && closes[k] > 0) hist.push(ak / closes[k]);
    }
    const atrRank = hist.length >= 60 ? hist.filter((x) => x < a / closes[i]).length / hist.length : NaN;
    // trade: entry next open, stop 2 ATR, target 2R
    const next = rows[i + 1];
    const entry = next.open;
    const risk = 2 * a;
    const stop = side === "BUY" ? entry - risk : entry + risk;
    const target = side === "BUY" ? entry + 2 * risk : entry - 2 * risk;
    let net = 0;
    let done = false;
    for (let k = i + 1; k < rows.length; k += 1) {
      const b = rows[k];
      const long = side === "BUY";
      const stopHit = long ? b.low <= stop : b.high >= stop;
      const targetHit = long ? b.high >= target : b.low <= target;
      if (stopHit || targetHit) {
        let exit = target;
        if (stopHit) {
          const g = long ? b.open < stop : b.open > stop;
          exit = g ? b.open : stop;
        }
        const gross = (long ? exit - entry : entry - exit) / risk;
        net = gross - (entry * bps) / 10000 / risk;
        done = true;
        break;
      }
    }
    if (!done) continue;
    out.push({ t: next.time, side, net, falseBreak, barsToFail, sweep, retest, rangeAtr, clv, volRatio, gapped, atrRank });
  }
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);

function report(label: string, ev: Event[]) {
  if (!ev.length) return;
  const fb = (100 * ev.filter((e) => e.falseBreak).length) / ev.length;
  console.log(`\n${label}: ${ev.length} اختراق، نسبة الكسر الكاذب ${fb.toFixed(0)}%، صافي ${mean(ev.map((e) => e.net)).toFixed(3)}R`);
  const cell = (name: string, keep: (e: Event) => boolean) => {
    const b = ev.filter(keep);
    if (b.length < 5) return;
    const fbB = (100 * b.filter((e) => e.falseBreak).length) / b.length;
    console.log(
      `   ${name.padEnd(18)} n=${String(b.length).padStart(3)} كسر كاذب=${fbB.toFixed(0)}% صافي=${mean(b.map((e) => e.net)).toFixed(2)}R`,
    );
  };
  cell("فيها sweep", (e) => e.sweep);
  cell("من غير sweep", (e) => !e.sweep);
  cell("اختُبر قبلها", (e) => e.retest);
  cell("شمعة الكسر ≥1ATR", (e) => e.rangeAtr >= 1);
  cell("شمعة الكسر <1ATR", (e) => e.rangeAtr < 1);
  cell("CLV≥0.65", (e) => e.clv >= 0.65);
  cell("CLV<0.65", (e) => e.clv < 0.65);
  cell("فوليوم ≥1.2×", (e) => e.volRatio >= 1.2);
  cell("فوليوم <1.2×", (e) => e.volRatio < 1.2);
  cell("فتح جاب برة", (e) => e.gapped);
  cell("فتح جوه المستوى", (e) => !e.gapped);
  cell("شراء", (e) => e.side === "BUY");
  cell("بيع", (e) => e.side === "SELL");
}

const sets = [
  { label: "BTC يومي", rows: D["BTC:1d"], asset: "BTC" },
  { label: "ETH يومي", rows: D["ETH:1d"], asset: "ETH" },
  { label: "XAU يومي", rows: D["XAU:1d"], asset: "XAU" },
  { label: "BTC 4 ساعات", rows: aggregate(H["BTC-USD"], 14400), asset: "BTC" },
];
console.log("=== المرحلة ٢: الكسر الحقيقي مقابل الكاذب (كل الميزات من شمعة الكسر نفسها)");
const all: Record<string, unknown>[] = [];
for (const s of sets) {
  const ev = events(s.rows, s.asset);
  report(s.label, ev);
  for (const e of ev) all.push({ set: s.label, ...e });
}
writeFileSync("data/stage2-breaks.json", JSON.stringify(all, null, 1));

/* filter candidates on the live strategies' trade set: IS/OOS */
console.log("\n=== فلترة الكسر الكاذب: تدريب/اختبار (على كل الاختراقات، الدخول عند فتح الشمعة التالية)");
for (const s of sets.slice(0, 3)) {
  const ev = events(s.rows, s.asset);
  const cut = s.rows[Math.floor(s.rows.length * 0.7)].time;
  const years = (s.rows[s.rows.length - 1].time - s.rows[0].time) / (365 * 86400);
  const variants: { id: string; keep: (e: Event) => boolean }[] = [
    { id: "الأساس", keep: () => true },
    { id: "sweep", keep: (e) => e.sweep },
    { id: "شمعة ≥1ATR", keep: (e) => e.rangeAtr >= 1 },
    { id: "CLV≥0.65", keep: (e) => e.clv >= 0.65 },
    { id: "فوليوم ≥1.2×", keep: (e) => e.volRatio >= 1.2 },
    { id: "sweep+شمعة", keep: (e) => e.sweep && e.rangeAtr >= 1 },
    { id: "sweep+CLV", keep: (e) => e.sweep && e.clv >= 0.65 },
  ];
  console.log(`\n${s.label}`);
  for (const v of variants) {
    const b = ev.filter(v.keep);
    if (b.length < 5) {
      console.log(`   ${v.id}: صفقات قليلة (${b.length})`);
      continue;
    }
    const net = b.map((e) => e.net);
    const is = b.filter((e) => e.t < cut).map((e) => e.net);
    const oos = b.filter((e) => e.t >= cut).map((e) => e.net);
    const t = net.length > 1 && sd(net) > 0 ? mean(net) / (sd(net) / Math.sqrt(net.length)) : 0;
    console.log(
      `   ${v.id.padEnd(12)} n=${String(net.length).padStart(3)} (${(net.length / years).toFixed(1)}/سنة) win=${((100 * net.filter((x) => x > 0).length) / net.length).toFixed(0)}% net=${mean(net).toFixed(3)}R t=${t.toFixed(2)} | تدريب ${mean(is).toFixed(3)}(${is.length}) اختبار ${mean(oos).toFixed(3)}(${oos.length})`,
    );
  }
}
