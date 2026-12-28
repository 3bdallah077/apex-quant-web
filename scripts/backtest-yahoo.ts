/**
 * Backtest every strategy on long Yahoo Finance history (BTC, ETH, XAU, EUR).
 *
 * Rules kept identical to the live engine:
 *  - indicators only from closed bars before the entry bar
 *  - entry at the next bar's open
 *  - stop checked before target inside the same bar
 *  - gap through the stop fills at the open
 *  - costs: taker fee + spread + slippage per side, plus short funding
 *  - in-sample = first 70% of trades by time, out-of-sample = last 30%
 *  - no parameter fitting anywhere: the rules are frozen, OOS is a pure holdout
 */
import { readFileSync, writeFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
type Trade = { t: number; side: "BUY" | "SELL"; gross: number; net: number; funded: number };

const FUNDING_PER_DAY = 0.0003; // 0.03% per day, charged on shorts only
const WINDOW = Number(process.env.WINDOW ?? 400);
const ONLY = (process.env.ONLY ?? "").split(",").filter(Boolean);

const data = JSON.parse(readFileSync(new URL("../data/yahoo.json", import.meta.url), "utf8")) as Record<string, Raw[]>;

function toBars(rows: Raw[], frame: number): Bar[] {
  // Re-index onto a continuous grid: FX and futures data have weekend/session
  // gaps, and the engine's analyzer restarts its window at every gap, which
  // would leave it blind on daily bars. Trading days become consecutive bars.
  const base = rows[0].time;
  const step = frame * 60;
  return rows.map((r, i) => ({
    time: base + i * step,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
}

function resample(rows: Raw[], stepSec: number): Raw[] {
  const out: Raw[] = [];
  let cur: Raw[] = [];
  let key: number | null = null;
  const flush = () => {
    if (!cur.length) return;
    out.push({
      time: cur[0].time,
      open: cur[0].open,
      high: Math.max(...cur.map((b) => b.high)),
      low: Math.min(...cur.map((b) => b.low)),
      close: cur[cur.length - 1].close,
      volume: cur.reduce((s, b) => s + (b.volume ?? 0), 0),
    });
    cur = [];
  };
  for (const r of rows) {
    const k = Math.floor(r.time / stepSec);
    if (key !== null && k !== key) flush();
    key = k;
    cur.push(r);
  }
  flush();
  return out;
}

function run(bars: Bar[], strategy: (typeof STRATEGIES)[number], frame: number): Trade[] {
  const costs = COSTS.taker;
  const costBps = roundTripBps(costs);
  const trades: Trade[] = [];
  let open: { side: "BUY" | "SELL"; entry: number; stop: number; target: number; t: number } | null = null;

  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const bar = bars[i];
    const o = Number(bar.open);
    const h = Number(bar.high);
    const l = Number(bar.low);

    if (open) {
      const stopHit = open.side === "BUY" ? l <= open.stop : h >= open.stop;
      const targetHit = open.side === "BUY" ? h >= open.target : l <= open.target;
      if (stopHit || targetHit) {
        const risk = Math.abs(open.entry - open.stop) || 1;
        let exit = open.stop;
        let gapped = false;
        if (stopHit) {
          gapped = open.side === "BUY" ? o < open.stop : o > open.stop;
          exit = gapped ? o : open.stop;
        } else {
          exit = open.target;
        }
        const gross = (open.side === "BUY" ? exit - open.entry : open.entry - exit) / risk;
        const cost = (open.entry * costBps) / 10000 / risk;
        const holdDays = Math.max(0, (Number(bar.time) - open.t) / 86400);
        const funding =
          open.side === "SELL" ? (open.entry * FUNDING_PER_DAY * holdDays) / risk : 0;
        trades.push({ t: open.t, side: open.side, gross, net: gross - cost - funding, funded: funding });
        open = null;
        continue;
      }
      continue;
    }

    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = strategy.plan(window, frame);
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = Number(next.open);
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0) || !Number.isFinite(entry)) continue;
    open = {
      side: plan.side,
      entry,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: Number(next.time),
    };
  }
  return trades;
}

function summarise(xs: number[]) {
  const n = xs.length;
  if (!n) return { n: 0, mean: 0, sd: 0, t: 0, dd: 0, pf: 0, wins: 0 };
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 0;
  let peak = 0;
  let eq = 0;
  let dd = 0;
  for (const x of xs) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  const win = xs.filter((x) => x > 0).reduce((s, x) => s + x, 0);
  const loss = Math.abs(xs.filter((x) => x < 0).reduce((s, x) => s + x, 0));
  return {
    n,
    mean: +mean.toFixed(3),
    sd,
    t: n > 1 && sd > 0 ? +(mean / (sd / Math.sqrt(n))).toFixed(2) : 0,
    dd: +dd.toFixed(2),
    pf: loss > 0 ? +(win / loss).toFixed(2) : win > 0 ? 99 : 0,
    wins: xs.filter((x) => x > 0).length,
  };
}

const sets: Array<{ asset: string; frame: number; bars: Bar[] }> = [];
for (const asset of ["BTC", "ETH", "XAU", "EUR"]) {
  const daily = data[`${asset}:1d`];
  const hourly = data[`${asset}:1h`];
  if (daily?.length) sets.push({ asset, frame: 1440, bars: toBars(daily, 1440) });
  if (hourly?.length) {
    sets.push({ asset, frame: 240, bars: toBars(resample(hourly, 4 * 3600), 240) });
    sets.push({ asset, frame: 60, bars: toBars(hourly, 60) });
  }
}

const out: Record<string, unknown>[] = [];
for (const set of sets) {
  if (ONLY.length && !ONLY.includes(`${set.asset}:${set.frame}`)) continue;
  for (const strategy of STRATEGIES) {
    const t0 = Date.now();
    const trades = run(set.bars, strategy, set.frame);
    const cut = set.bars[Math.floor(set.bars.length * 0.7)]?.time ?? 0;
    const is = trades.filter((x) => x.t < cut);
    const oos = trades.filter((x) => x.t >= cut);
    const s = summarise(trades.map((x) => x.net));
    const g = summarise(trades.map((x) => x.gross));
    const os = summarise(oos.map((x) => x.net));
    const first = new Date(Number(set.bars[0].time) * 1000).toISOString().slice(0, 10);
    const last = new Date(Number(set.bars[set.bars.length - 1].time) * 1000).toISOString().slice(0, 10);
    out.push({
      strategy: strategy.id,
      asset: set.asset,
      frame: set.frame,
      grossR: g.mean,
      netR: s.mean,
      trades: s.n,
      winRate: s.n ? +((100 * s.wins) / s.n).toFixed(1) : 0,
      profitFactor: s.pf,
      maxDrawdownR: s.dd,
      tStat: s.t,
      oosTrades: os.n,
      oosNetR: os.mean,
      oosProfitFactor: os.pf,
      isNetR: summarise(is.map((x) => x.net)).mean,
      period: `${first}..${last}`,
      bars: set.bars.length,
      source: set.frame === 1440 ? "Yahoo Finance daily" : "Yahoo Finance 1h (4h resampled)",
      certified: s.n >= 100 && s.t >= 2 && s.mean > 0 && os.n >= 30 && os.mean > 0,
      elapsedMs: Date.now() - t0,
    });
    const row = out[out.length - 1] as Record<string, number | string | boolean>;
    console.log(
      `${String(row.asset)} ${String(row.frame)} ${String(row.strategy).padEnd(26)} n=${String(row.trades).padStart(4)} net=${String(row.netR).padStart(7)} gross=${String(row.grossR).padStart(7)} PF=${String(row.profitFactor).padStart(5)} DD=${String(row.maxDrawdownR).padStart(6)} t=${String(row.tStat).padStart(6)} oos(n=${String(row.oosTrades)}) ${String(row.oosNetR).padStart(7)} cert=${String(row.certified)} ${String(row.elapsedMs)}ms`,
    );
  }
}

writeFileSync(new URL("../src/engine/stats-yahoo.json", import.meta.url), JSON.stringify(out, null, 1));
console.log(`\nwrote ${out.length} rows to src/engine/stats-yahoo.json`);
