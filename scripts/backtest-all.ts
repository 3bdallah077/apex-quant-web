import { writeFileSync } from "node:fs";
import { backtestStrategy, COSTS, STRATEGIES, type Stats } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

const krakenPairs: Record<string, string> = { BTC: "XXBTZUSD", EUR: "ZEURZUSD" };

async function kraken(pair: string, interval: number): Promise<Bar[]> {
  const r = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${interval}`, {
    signal: AbortSignal.timeout(15000),
  });
  const j = (await r.json()) as { error: string[]; result: Record<string, unknown> };
  if (j.error.length) throw new Error(j.error.join(","));
  const key = Object.keys(j.result).find((k) => k !== "last");
  if (!key) throw new Error("no rows");
  const rows = j.result[key] as unknown as (string | number)[][];
  return rows.map((row, i) => ({
    time: Number(row[0]),
    open: String(row[1]),
    high: String(row[2]),
    low: String(row[3]),
    close: String(row[4]),
    volume: String(row[6]),
    confirmed: i < rows.length - 1,
  }));
}

async function coinbaseDaily(product: string, years: number): Promise<Bar[]> {
  const end = Date.now();
  const start = end - years * 365 * 86400 * 1000;
  const out: Bar[] = [];
  let cursor = start;
  const step = 86400 * 290 * 1000;
  while (cursor < end) {
    const chunkEnd = Math.min(cursor + step, end);
    const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=86400&start=${new Date(cursor).toISOString()}&end=${new Date(chunkEnd).toISOString()}`;
    const r = await fetch(url, { headers: { "user-agent": "apex-quant-pro/0.3" }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`coinbase ${r.status}`);
    const rows = (await r.json()) as number[][];
    for (const [t, low, high, open, close, volume] of rows)
      out.push({
        time: t,
        open: String(open),
        high: String(high),
        low: String(low),
        close: String(close),
        volume: String(volume),
        confirmed: true,
      });
    cursor = chunkEnd;
    await new Promise((r) => setTimeout(r, 250));
  }
  const map = new Map<number, Bar>();
  for (const b of out) map.set(b.time, b);
  return [...map.values()].sort((a, b) => a.time - b.time);
}

async function main() {
  const sets: Array<{ asset: string; frame: number; bars: Bar[]; source: string }> = [];
  for (const [asset, pair] of Object.entries(krakenPairs)) {
    for (const frame of [60, 240]) {
      try {
        sets.push({ asset, frame, bars: await kraken(pair, frame), source: "Kraken OHLC (720 bars)" });
      } catch (e) {
        console.error("kraken fail", asset, frame, e);
      }
    }
  }
  try {
    sets.push({ asset: "BTC", frame: 1440, bars: await coinbaseDaily("BTC-USD", 2), source: "Coinbase candles (2y)" });
  } catch (e) {
    console.error("coinbase fail", e);
  }

  const rows: Stats[] = [];
  for (const set of sets) {
    for (const strategy of STRATEGIES) {
      const full = backtestStrategy(set.bars, strategy, set.asset, set.frame, COSTS.taker);
      const cut = Math.floor(set.bars.length * 0.7);
      const oos = backtestStrategy(set.bars.slice(cut), strategy, set.asset, set.frame, COSTS.taker);
      rows.push({
        strategy: strategy.id,
        asset: set.asset,
        frame: set.frame,
        grossR: full.grossR,
        netR: full.netR,
        trades: full.trades,
        winRate: full.winRate,
        tStat: full.tStat,
        maxDrawdownR: full.maxDrawdownR,
        oosTrades: oos.trades,
        oosNetR: oos.netR,
        period: full.period,
        source: set.source,
        certified: full.trades >= 100 && full.tStat >= 2 && full.netR > 0 && oos.netR > 0,
      });
    }
  }
  writeFileSync(new URL("../src/engine/stats.json", import.meta.url), JSON.stringify(rows, null, 1));
  for (const r of rows)
    console.log(
      `${r.asset.padEnd(4)} ${String(r.frame).padStart(5)} ${r.strategy.padEnd(24)} n=${String(r.trades).padStart(3)} win=${String(r.winRate).padStart(5)} gross=${String(r.grossR).padStart(7)} net=${String(r.netR).padStart(7)} t=${String(r.tStat).padStart(6)} dd=${String(r.maxDrawdownR).padStart(6)} oos=${String(r.oosNetR).padStart(7)} ${r.certified ? "CERT" : "not"}`,
    );
}

void main();
