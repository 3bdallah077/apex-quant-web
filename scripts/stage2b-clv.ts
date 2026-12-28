/**
 * Stage 2 follow-up — the two features that looked useful on the breakout
 * population (CLV of the breakout bar, volume expansion) tested inside the
 * sequential strategies, in-sample and out-of-sample.
 */
import { readFileSync } from "node:fs";
import type { Bar } from "../src/engine/core";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, R[]>;
const BPS: Record<string, number> = { BTC: 8, ETH: 8, XAU: 2.5 };
const WINDOW = 400;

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

type Gate = (i: number, side: "BUY" | "SELL") => boolean;

function sim(rows: R[], asset: string, mode: "channel" | "2r", gate?: Gate) {
  const atr = atrSeries(rows);
  const bps = BPS[asset] ?? 8;
  const trades: { t: number; net: number }[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number } | null = null;
  for (let i = 60; i < rows.length - 1; i += 1) {
    const r = rows[i];
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? r.low <= pos.stop : r.high >= pos.stop;
      const targetHit = long ? r.high >= pos.target : r.low <= pos.target;
      let ruleExit = false;
      if (mode === "channel" && i >= 21) {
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
        trades.push({ t: pos.t, net: gross - (pos.entry * bps) / 10000 / pos.risk });
        pos = null;
      }
      continue;
    }
    const a = atr[i - 14];
    if (!Number.isFinite(a) || a <= 0) continue;
    const win = rows.slice(i - 55, i);
    const hi = Math.max(...win.map((x) => x.high));
    const lo = Math.min(...win.map((x) => x.low));
    const side: "BUY" | "SELL" | null = r.close > hi ? "BUY" : r.close < lo ? "SELL" : null;
    if (!side) continue;
    if (gate && !gate(i, side)) continue;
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
      idx: i + 1,
    };
  }
  void WINDOW;
  return trades;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);

for (const asset of ["BTC", "ETH", "XAU"]) {
  const rows = D[`${asset}:1d`];
  const cut = rows[Math.floor(rows.length * 0.7)].time;
  const years = (rows[rows.length - 1].time - rows[0].time) / (365 * 86400);
  console.log(`\n${asset} يومي`);
  for (const mode of ["channel", "2r"] as const) {
    const variants: { id: string; gate?: Gate }[] = [
      { id: "الأساس" },
      {
        id: "CLV≥0.65",
        gate: (i, side) => {
          const b = rows[i];
          const rng = b.high - b.low;
          if (!(rng > 0)) return false;
          const clv = side === "BUY" ? (b.close - b.low) / rng : (b.high - b.close) / rng;
          return clv >= 0.65;
        },
      },
      {
        id: "فوليوم≥1.2×",
        gate: (i) => {
          const w = rows.slice(Math.max(0, i - 20), i);
          const avg = w.reduce((x, y) => x + (y.volume ?? 0), 0) / Math.max(1, w.length);
          return avg > 0 ? (rows[i].volume ?? 0) / avg >= 1.2 : false;
        },
      },
      {
        id: "CLV+فوليوم",
        gate: (i, side) => {
          const b = rows[i];
          const rng = b.high - b.low;
          if (!(rng > 0)) return false;
          const clv = side === "BUY" ? (b.close - b.low) / rng : (b.high - b.close) / rng;
          const w = rows.slice(Math.max(0, i - 20), i);
          const avg = w.reduce((x, y) => x + (y.volume ?? 0), 0) / Math.max(1, w.length);
          const vr = avg > 0 ? (rows[i].volume ?? 0) / avg : 0;
          return clv >= 0.65 && vr >= 1.2;
        },
      },
    ];
    for (const v of variants) {
      const ts = sim(rows, asset, mode, v.gate);
      if (ts.length < 5) {
        console.log(`  ${mode} ${v.id}: صفقات قليلة (${ts.length})`);
        continue;
      }
      const net = ts.map((t) => t.net);
      const is = ts.filter((t) => t.t < cut).map((t) => t.net);
      const oos = ts.filter((t) => t.t >= cut).map((t) => t.net);
      const t = net.length > 1 && sd(net) > 0 ? mean(net) / (sd(net) / Math.sqrt(net.length)) : 0;
      console.log(
        `  ${mode.padEnd(7)} ${v.id.padEnd(11)} n=${String(net.length).padStart(3)} (${(net.length / years).toFixed(1)}/سنة) win=${((100 * net.filter((x) => x > 0).length) / net.length).toFixed(0)}% net=${mean(net).toFixed(3)}R t=${t.toFixed(2)} | تدريب ${mean(is).toFixed(3)}(${is.length}) اختبار ${mean(oos).toFixed(3)}(${oos.length})`,
      );
    }
  }
}
