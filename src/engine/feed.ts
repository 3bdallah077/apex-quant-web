import { parse } from "lossless-json";
import { z } from "zod";
import { depthMetrics, reconcile } from "./book";
import { D, price } from "./core";
import { hasDatabase } from "@/db";
import { ExecutedTradeInput, reconcileExecutedTradesDb } from "./persistence";

const tick = z.object({
  symbol: z.literal("BTC/USD"),
  trade_id: z.string().regex(/^\d+$/),
  price,
  qty: price,
  side: z.enum(["buy", "sell"]),
  timestamp: z.string(),
});
const update = z.object({
  symbol: z.literal("BTC/USD"),
  asks: z.array(z.object({ price, qty: z.string() })).optional(),
  bids: z.array(z.object({ price, qty: z.string() })).optional(),
  checksum: z.string().regex(/^\d+$/),
});
const message = z.object({
  method: z.string().optional(),
  req_id: z.string().optional(),
  success: z.boolean().optional(),
  channel: z.string().optional(),
  type: z.string().optional(),
  data: z.array(z.unknown()).optional(),
  result: z.object({ channel: z.string(), symbol: z.string() }).optional(),
});

export type StreamData = {
  at: number;
  last: string | null;
  book: ReturnType<typeof depthMetrics> | null;
  delta: string;
  count: number;
  tradeAt: number;
  epoch: number;
};

type Listener = (state: StreamData | null) => void;
const listeners = new Set<Listener>();
let generation = 0,
  retries = 0;
let cleanup = () => {};
let pendingTrades: ExecutedTradeInput[] = [];
let flushing = false;

function flushTrades(isReconnect: boolean) {
  if (!hasDatabase || flushing || !pendingTrades.length) return;
  flushing = true;
  const batch = pendingTrades.slice(0, 200);
  pendingTrades = pendingTrades.slice(batch.length);
  reconcileExecutedTradesDb(batch, { isReconnect })
    .catch(() => {
      // Keep bounded retry queue on transient DB hiccup
      if (pendingTrades.length < 500) {
        pendingTrades = [...batch, ...pendingTrades].slice(-500);
      }
    })
    .finally(() => {
      flushing = false;
    });
}

function send(data: StreamData | null) {
  listeners.forEach((fn) => fn(data));
}

function connect() {
  const epoch = ++generation,
    isReconnect = epoch > 1,
    ws = new WebSocket("wss://ws.kraken.com/v2");
  let heard = Date.now(),
    bookAt = 0,
    tradeAt = 0,
    last: string | null = null,
    book: ReturnType<typeof reconcile> | null = null,
    delta = new D(0),
    count = 0,
    maxId = BigInt(0),
    dirty = false,
    reconciledReconnect = false;
  const ack = new Set<string>();
  const channels = ["book", "trade"];
  const base = epoch * 10;
  const timer = setInterval(() => {
    if (Date.now() - heard > 9000) {
      recover();
      return;
    }
    if (pendingTrades.length) {
      flushTrades(isReconnect && !reconciledReconnect);
      reconciledReconnect = true;
    }
    if (dirty && ack.size === 2) {
      dirty = false;
      send({
        epoch,
        at: bookAt,
        tradeAt,
        last,
        count,
        delta: delta.toFixed(),
        book: book ? depthMetrics(book) : null,
      });
    }
  }, 500);
  cleanup = () => {
    generation++;
    clearInterval(timer);
    ws.close();
  };
  function recover() {
    if (generation !== epoch) return;
    cleanup();
    send(null);
    const timeout = setTimeout(
      connect,
      Math.min(30000, 1000 * 2 ** Math.min(retries++, 5)),
    );
    cleanup = () => clearTimeout(timeout);
  }
  ws.onopen = () => {
    if (epoch !== generation) return;
    channels.forEach((channel, i) =>
      ws.send(
        JSON.stringify({
          method: "subscribe",
          params: {
            channel,
            symbol: ["BTC/USD"],
            snapshot: i === 0,
            ...(i ? {} : { depth: 10 }),
          },
          req_id: base + i,
        }),
      ),
    );
  };
  ws.onclose = ws.onerror = recover;
  ws.onmessage = (e) => {
    if (epoch !== generation) return;
    try {
      const m = message.parse(parse(e.data, null, (v) => v));
      heard = Date.now();
      if (m.method === "subscribe") {
        if (
          !m.success ||
          !m.result ||
          m.result.symbol !== "BTC/USD" ||
          m.result.channel !== channels[Number(m.req_id) - base]
        )
          throw Error();
        ack.add(m.result.channel);
        return;
      }
      if (
        m.channel === "status" &&
        z.object({ system: z.string() }).parse(m.data?.[0]).system !== "online"
      )
        throw Error();
      if (m.channel === "book") {
        if (
          !ack.has("book") ||
          !m.data?.length ||
          (!book && m.type !== "snapshot") ||
          !["snapshot", "update"].includes(m.type ?? "")
        )
          throw Error();
        for (const v of m.data) {
          const next = update.parse(v);
          book = reconcile(
            m.type === "snapshot" ? null : book,
            next,
            +next.checksum,
          );
          bookAt = heard;
          dirty = true;
          retries = 0;
        }
      }
      if (m.channel === "trade" && m.type === "update" && ack.has("trade")) {
        for (const v of m.data ?? []) {
          const row = tick.parse(v),
            id = BigInt(row.trade_id),
            at = Date.parse(row.timestamp);
          if (id <= maxId) continue;
          if (
            !Number.isFinite(at) ||
            at < tradeAt ||
            Math.abs(heard - at) > 10000
          )
            throw Error();
          maxId = id;
          tradeAt = at;
          last = row.price;
          count++;
          delta = delta.add(row.side === "buy" ? row.qty : "-" + row.qty);
          dirty = true;
          if (pendingTrades.length < 500) {
            pendingTrades.push({
              provider: "Kraken",
              asset: "BTC",
              tradeId: row.trade_id,
              tradeTimeMs: at,
              price: row.price,
              qty: row.qty,
              side: row.side,
              epoch,
              receivedAt: heard,
            });
          }
        }
      }
    } catch {
      recover();
    }
  };
}

export function listen(fn: Listener) {
  listeners.add(fn);
  if (listeners.size === 1) connect();
  return () => {
    listeners.delete(fn);
    if (!listeners.size) cleanup();
  };
}
