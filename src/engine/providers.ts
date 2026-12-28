import { eligibility } from "./decision";
import { gateContext } from "./gates";
import { analyze } from "./analysis";
import { setupFrom } from "./setup";
import { parse } from "lossless-json";
import { z } from "zod";
import { Asset, price, validate, spread, change, frames, Bar } from "./core";
import { hasDatabase } from "@/db";
import { persistConfirmedCandlesDb } from "./persistence";

const cache = new Map<string, { until: number; task: Promise<unknown> }>();
function read(url: string, seconds: number) {
  const old = cache.get(url);
  if (old && old.until > Date.now()) return old.task;
  const task = (async () => {
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
    });
    if (!response.ok) throw Error("provider");
    const text = await response.text();
    if (text.length > 2000000) throw Error("oversized");
    return parse(text, null, (v) => v) as unknown;
  })();
  cache.set(url, { until: Date.now() + 1000 * seconds, task });
  return task;
}

const codes = { BTC: "XXBTZUSD", EUR: "ZEURZUSD", ETH: "XETHZUSD", XAU: "PAXGUSD", SOL: "SOLUSD", BNB: "BNBUSD" };
export async function kraken(
  method:
    | "Time"
    | "SystemStatus"
    | "AssetPairs"
    | "Ticker"
    | "OHLC"
    | "Depth"
    | "Trades",
  pair = "",
  interval = 60,
) {
  const query = pair
    ? "?pair=" + pair + (method === "OHLC" ? "&interval=" + interval : "")
    : "";
  const value = await read(
    "https://api.kraken.com/0/public/" + method + query,
    method === "OHLC" && interval !== 60 ? 50 : 20,
  );
  return z
    .object({
      error: z.array(z.string()).length(0),
      result: z.record(z.string(), z.unknown()),
    })
    .parse(value).result;
}

const date = (ago: number) =>
  new Date(Date.now() - 86400000 * ago).toISOString().slice(0, 10);

/**
 * Yahoo Finance daily bars, re-indexed onto a continuous grid.
 *
 * Gold (GC=F) and FX trade five days a week, so their daily series has weekend
 * gaps. The engine's analyzer restarts its window at every gap, which would
 * leave it with fewer than 50 usable bars. Trading days become consecutive
 * bars, and the newest bar keeps its real timestamp so freshness stays honest.
 */
async function yahooDaily(symbol: string, frame: number, range = "2y"): Promise<Bar[]> {
  const data = (await read(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${range}`,
    900,
  )) as {
    chart?: { result?: { timestamp?: number[]; indicators?: { quote?: Record<string, (number | null)[]>[] } }[] };
  };
  const result = data.chart?.result?.[0];
  const stamps = result?.timestamp ?? [];
  const q = result?.indicators?.quote?.[0] ?? {};
  const raw: { time: number; open: string; high: string; low: string; close: string; volume: string }[] = [];
  for (let i = 0; i < stamps.length; i += 1) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    raw.push({
      time: Number(stamps[i]),
      open: String(Number(o)),
      high: String(Number(h)),
      low: String(Number(l)),
      close: String(Number(c)),
      volume: String(Number(q.volume?.[i] ?? 0)),
    });
  }
  // Drop the still-forming last session, then re-index so trading days are consecutive.
  const closed = raw.filter((b) => b.time + frame * 60 <= Date.now() / 1000);
  const kept = closed.slice(-700);
  if (kept.length < 60) return [];
  const lastT = kept[kept.length - 1].time;
  return kept.map((b, i) => ({
    ...b,
    time: lastT - (kept.length - 1 - i) * frame * 60,
    confirmed: i < kept.length - 1,
  })) as unknown as Bar[];
}

/**
 * Yahoo gold intraday (GC=F hourly), aggregated to the requested frame and
 * re-indexed onto a continuous grid like the daily feed. Kraken PAXG only
 * returns 30 days at 1h, which is not enough for a 4h backtest window.
 */
async function yahooGoldIntraday(frame: number): Promise<Bar[]> {
  const data = (await read(
    `https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF?interval=1h&range=730d`,
    900,
  )) as {
    chart?: { result?: { timestamp?: number[]; indicators?: { quote?: Record<string, (number | null)[]>[] } }[] };
  };
  const result = data.chart?.result?.[0];
  const stamps = result?.timestamp ?? [];
  const q = result?.indicators?.quote?.[0] ?? {};
  const secs = frame * 60;
  const buckets = new Map<number, { open: number; high: number; low: number; close: number }>();
  for (let i = 0; i < stamps.length; i += 1) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    const k = Math.floor(Number(stamps[i]) / secs) * secs;
    const cur = buckets.get(k);
    if (!cur) buckets.set(k, { open: Number(o), high: Number(h), low: Number(l), close: Number(c) });
    else {
      cur.high = Math.max(cur.high, Number(h));
      cur.low = Math.min(cur.low, Number(l));
      cur.close = Number(c);
    }
  }
  const rows = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
  const closed = rows.filter(([t]) => t + secs <= Date.now() / 1000).slice(-700);
  if (closed.length < 60) return [];
  const lastT = closed[closed.length - 1][0];
  return closed.map(([t, v], i) => ({
    time: lastT - (closed.length - 1 - i) * secs,
    open: String(v.open),
    high: String(v.high),
    low: String(v.low),
    close: String(v.close),
    volume: "0",
    confirmed: i < closed.length - 1,
  })) as unknown as Bar[];
}

export async function history(
  asset: Asset,
  frame: number,
  opts: { skipPersist?: boolean } = {},
) {
  if (!frames.includes(frame)) throw Error("interval");
  if (asset === "XAU") {
    if (frame === 240 || frame === 60) {
      const bars = await yahooGoldIntraday(frame);
      return { bars, gaps: 0 };
    }
    if (frame !== 1440) throw Error("daily only");
    // PAXG/USD on Kraken is a real, tradable gold ounce with a live book, so it
    // gives both bars and an executable BBO. Yahoo GC=F stays as the fallback.
    try {
      const rawPaxg = await kraken("OHLC", "PAXGUSD", frame);
      const rowsPaxg = z
        .array(
          z.tuple([
            z.string(),
            price,
            price,
            price,
            price,
            z.string().regex(/^\d+(\.\d+)?$/),
            z.string(),
            z.string(),
          ]),
        )
        .parse(rawPaxg[codes.XAU]);
      if (rowsPaxg.length >= 270) {
        const validated = validate(
          rowsPaxg.map(([t, open, high, low, close, vwap, volume, n], i) => ({
            time: +t,
            open,
            high,
            low,
            close,
            vwap,
            volume,
            count: +n,
            confirmed: i < rowsPaxg.length - 1,
          })),
          frame,
        );
        if (hasDatabase && !opts.skipPersist) {
          persistConfirmedCandlesDb("Kraken PAXG", asset, frame, validated.bars, {
            sourceEvent: "rest_sync",
          }).catch(() => {});
        }
        return validated;
      }
    } catch {
      // fall through to Yahoo
    }
    // The free gold API only serves about a month of history, which is not
    // enough for a 270-bar strategy. Prefer Yahoo's continuous GC=F series and
    // keep the gold API as a fallback for the live quote.
    try {
      const yahoo = await yahooDaily("GC=F", frame);
      if (yahoo.length >= 270) {
        const validated = validate(yahoo, frame);
        if (hasDatabase && !opts.skipPersist) {
          persistConfirmedCandlesDb("Yahoo GC=F", asset, frame, validated.bars, {
            sourceEvent: "rest_sync",
          }).catch(() => {});
        }
        return validated;
      }
    } catch {
      // fall through to the gold API
    }
    const data = await read(
      `https://api.goldprice.dev/v1/bars?symbol=XAU-USD-SPOT&interval=1d&from=${date(28)}&to=${date(0)}&limit=30`,
      900,
    );
    const rows = z
      .object({
        symbol: z.literal("XAU-USD-SPOT"),
        interval: z.literal("1d"),
        bars: z.array(
          z.object({
            bar_start: z.string(),
            open: price,
            high: price,
            low: price,
            close: price,
            is_closed: z.boolean(),
          }),
        ),
      })
      .parse(data).bars;
    const validated = validate(
      rows.reverse().map((r) => ({
        ...r,
        time: Date.parse(r.bar_start) / 1000,
        volume: null,
        confirmed: r.is_closed,
      })),
      frame,
    );
    if (hasDatabase && !opts.skipPersist) {
      persistConfirmedCandlesDb("Goldprice.dev", asset, frame, validated.bars, {
        sourceEvent: "rest_sync",
      }).catch(() => {});
    }
    return validated;
  }

  // codes is the single place a Kraken pair is named; a hardcoded ternary here
  // silently asked for EURUSD for any asset it did not list.
  const pair = codes[asset];
  const raw = await kraken("OHLC", pair, frame);
  const rows = z
    .array(
      z.tuple([
        z.string(),
        price,
        price,
        price,
        price,
        z.string().regex(/^\d+(\.\d+)?$/),
        z.string(),
        z.string(),
      ]),
    )
    .parse(raw[codes[asset]]);
  const validated = validate(
    rows.map(([t, open, high, low, close, vwap, volume, n], i) => ({
      time: +t,
      open,
      high,
      low,
      close,
      vwap,
      volume,
      count: +n,
      confirmed: i < rows.length - 1,
    })),
    frame,
  );
  // Best-effort durable append-only persistence of confirmed Kraken candles
  if (hasDatabase && !opts.skipPersist) {
    persistConfirmedCandlesDb("Kraken", asset, frame, validated.bars, {
      sourceEvent: "rest_sync",
    }).catch(() => {});
  }
  return validated;
}

/** Near-live spot fallback when the gold quote API is unavailable. */
async function yahooSpot(symbol: string): Promise<{ last: string; at: number; book: null } | null> {
  try {
    const data = (await read(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&range=1d`,
      60,
    )) as { chart?: { result?: { meta?: { regularMarketPrice?: number; regularMarketTime?: number } }[] } };
    const meta = data.chart?.result?.[0]?.meta;
    const px = Number(meta?.regularMarketPrice);
    if (!Number.isFinite(px) || px <= 0) return null;
    return { last: String(px), at: (meta?.regularMarketTime ?? Math.floor(Date.now() / 1000)) * 1000, book: null };
  } catch {
    return null;
  }
}

async function quote(asset: Asset) {
  if (asset === "XAU") {
    // Real venue quote with bid/ask for gold.
    try {
      const data = await kraken("Ticker", "PAXGUSD");
      const q = z
        .object({ a: z.array(z.string()).min(1), b: z.array(z.string()).min(1), c: z.array(z.string()).min(1) })
        .parse(data[codes.XAU]);
      return { last: price.parse(q.c[0]), at: Date.now(), book: spread(q.b[0], q.a[0]) };
    } catch {
      // fall through to the spot APIs
    }
    try {
    const q = z
      .object({
        symbol: z.literal("XAU"),
        currency: z.literal("USD"),
        price,
        updatedAt: z.string(),
      })
      .parse(await read("https://api.gold-api.com/price/XAU", 30));
    const at = Date.parse(q.updatedAt);
    if (!Number.isFinite(at) || at > Date.now() + 5000) throw Error("time");
    return { last: q.price, at, book: null };
    } catch {
      // Primary gold quote is down or stale: fall back to the futures spot print.
      const spot = await yahooSpot("GC=F");
      if (spot) return spot;
      throw Error("gold_quote_unavailable");
    }
  }
  const pair = codes[asset];
  const data = await kraken("Ticker", pair);
  const list = z.array(z.string()).min(1);
  const q = z.object({ a: list, b: list, c: list }).parse(data[pair]);
  return {
    last: price.parse(q.c[0]),
    at: cache.get(`https://api.kraken.com/0/public/Ticker?pair=${pair}`)!.until - 20000,
    book: spread(q.b[0], q.a[0]),
  };
}

export async function market(
  asset: Asset,
  frame: number,
  opts: { skipPersist?: boolean } = {},
) {
  const source =
    asset === "XAU" ? (frame === 1440 ? "Kraken PAXG/USD" : "Yahoo GC=F hourly") : "Kraken";
  const [q, h] = await Promise.all([
    quote(asset).catch(() => null),
    history(asset, frame, opts).catch(() => null),
  ]);
  const bars: Bar[] = h?.bars || [];
  const origin =
    asset === "XAU"
      ? bars.at(-1)
      : 1440 % frame === 0
        ? bars.at(-1 - 1440 / frame)
        : undefined;
  const delta =
    origin && bars.length && !(asset !== "XAU" && h?.gaps)
      ? change(bars.at(-1)!.close, asset === "XAU" ? origin.open : origin.close)
      : null;
  // Same gates the scheduled evaluator uses, so the page and the journal agree.
  const gateCtx = await gateContext(asset, frame).catch(() => null);
  const analysis = bars.length ? analyze(bars, frame) : null;
  const setup = analysis && q ? setupFrom(analysis, Number(q.last), frame) : null;
  return {
    asset,
    frame,
    source,
    q,
    bars,
    gaps: h?.gaps ?? null,
    delta,
    ...eligibility(asset, bars, h?.gaps ?? null, q?.at, Date.now(), {
      calendarAvailable: gateCtx?.calendar.available,
      calendarDetail: gateCtx?.calendarDetail,
      risk: gateCtx ? { ok: gateCtx.risk.ok, detail: gateCtx.risk.detail } : undefined,
      strategy: gateCtx?.strategy,
      setup,
    }),
  };
}

export type Market = Awaited<ReturnType<typeof market>>;
export const overview = () =>
  Promise.all(
    (["BTC", "XAU", "EUR"] as const).map((a) =>
      market(a, a === "XAU" ? 1440 : 60),
    ),
  );
export async function snapshot() {
  const initial = await overview();
  return { initial, clock: Date.now() };
}
