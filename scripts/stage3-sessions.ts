/**
 * Stage 3 — sessions and timing.
 *
 * 1) Volatility and drift by session for each asset (Asia 00-07 UTC, London
 *    07-12, New York 12-21, late 21-24).
 * 2) Does the entry session change the outcome? Measured on real strategy
 *    entries (gold 1h Donchian, gold 4h, BTC breakouts) with net R per session.
 */
import { readFileSync } from "node:fs";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const H = JSON.parse(readFileSync("data/universe-hourly.json", "utf8")) as Record<string, R[]>;
const BPS: Record<string, number> = { BTC: 8, ETH: 8, XAU: 2.5 };

const sessionOf = (t: number) => {
  const h = new Date(t * 1000).getUTCHours();
  if (h < 7) return "آسيا";
  if (h < 12) return "لندن";
  if (h < 21) return "نيويورك";
  return "متأخر";
};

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

console.log("=== المرحلة ٣: التقلب والانحياز حسب الجلسة (شموع ساعة، 2 سنين)");
for (const [sym, label] of [
  ["GC=F", "الذهب"],
  ["BTC-USD", "BTC"],
  ["ETH-USD", "ETH"],
  ["EURUSD=X", "EURUSD"],
] as const) {
  const rows = H[sym];
  if (!rows?.length) continue;
  const buckets = new Map<string, { n: number; abs: number; drift: number; range: number }>();
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const prev = rows[i - 1].close;
    if (!(prev > 0)) continue;
    const ret = (r.close / prev - 1) * 10000; // bps
    const rng = ((r.high - r.low) / prev) * 10000;
    const s = sessionOf(r.time);
    const b = buckets.get(s) ?? { n: 0, abs: 0, drift: 0, range: 0 };
    b.n += 1;
    b.abs += Math.abs(ret);
    b.drift += ret;
    b.range += rng;
    buckets.set(s, b);
  }
  console.log(`\n${label}:`);
  for (const s of ["آسيا", "لندن", "نيويورك", "متأخر"]) {
    const b = buckets.get(s);
    if (!b) continue;
    console.log(
      `   ${s.padEnd(8)} شموع=${String(b.n).padStart(5)} متوسط الحركة=${(b.abs / b.n).toFixed(1)}bps متوسط المدى=${(b.range / b.n).toFixed(1)}bps انحياز=${(b.drift / b.n).toFixed(2)}bps`,
    );
  }
}

/* entries: gold 1h / 4h donchian, BTC 4h breakout */
function trades(rows: R[], asset: string, entryN: number, frame: number) {
  const atr = atrSeries(rows);
  const bps = BPS[asset] ?? 8;
  const out: { t: number; net: number }[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number } | null = null;
  for (let i = entryN + 20; i < rows.length - 1; i += 1) {
    const r = rows[i];
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? r.low <= pos.stop : r.high >= pos.stop;
      const targetHit = long ? r.high >= pos.target : r.low <= pos.target;
      if (stopHit || targetHit) {
        let exit = pos.target;
        if (stopHit) {
          const g = long ? r.open < pos.stop : r.open > pos.stop;
          exit = g ? r.open : pos.stop;
        }
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        out.push({ t: pos.t, net: gross - (pos.entry * bps) / 10000 / pos.risk });
        pos = null;
      }
      continue;
    }
    const a = atr[i - 14];
    if (!Number.isFinite(a) || a <= 0) continue;
    const w = rows.slice(i - entryN, i);
    const hi = Math.max(...w.map((x) => x.high));
    const lo = Math.min(...w.map((x) => x.low));
    const side: "BUY" | "SELL" | null = r.close > hi ? "BUY" : r.close < lo ? "SELL" : null;
    if (!side) continue;
    const next = rows[i + 1];
    const entry = next.open;
    const risk = 2 * a;
    if (!(risk > 0)) continue;
    pos = {
      side,
      entry,
      risk,
      stop: side === "BUY" ? entry - risk : entry + risk,
      target: side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: next.time,
    };
  }
  void frame;
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

console.log("\n=== هل توقيت الدخول بيفرق؟ (صافي R حسب جلسة الدخول)");
for (const [sym, label, asset, n, secs] of [
  ["GC=F", "الذهب ساعة", "XAU", 20, 3600],
  ["GC=F", "الذهب 4 ساعات", "XAU", 20, 14400],
  ["BTC-USD", "BTC 4 ساعات", "BTC", 20, 14400],
  ["BTC-USD", "BTC ساعة", "BTC", 20, 3600],
] as const) {
  const rows = secs === 3600 ? H[sym] : aggregate(H[sym], secs);
  const ts = trades(rows, asset, n, secs / 60);
  if (ts.length < 20) {
    console.log(`${label}: صفقات قليلة (${ts.length})`);
    continue;
  }
  console.log(`\n${label}: ${ts.length} صفقة، متوسط ${mean(ts.map((t) => t.net)).toFixed(3)}R`);
  for (const s of ["آسيا", "لندن", "نيويورك", "متأخر"]) {
    const b = ts.filter((t) => sessionOf(t.t) === s);
    if (!b.length) continue;
    console.log(
      `   ${s.padEnd(8)} n=${String(b.length).padStart(3)} win=${((100 * b.filter((t) => t.net > 0).length) / b.length).toFixed(0)}% net=${mean(b.map((t) => t.net)).toFixed(2)}R`,
    );
  }
}
