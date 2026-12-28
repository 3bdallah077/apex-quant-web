import { analyze, ema, rsi } from "./analysis";
import type { Bar } from "./core";

/**
 * Every strategy the project knows about, in one place, each with an executable
 * plan function so it can be backtested and evaluated identically.
 * All of them are research/paper only; none is certified for real money.
 */
export type Side = "BUY" | "SELL";

export type CostModel = {
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  spreadBpsPerSide: number;
  execution: "maker" | "taker";
};

export const COSTS: Record<string, CostModel> = {
  taker: { feeBpsPerSide: 26, slippageBpsPerSide: 2, spreadBpsPerSide: 1, execution: "taker" },
  maker: { feeBpsPerSide: 16, slippageBpsPerSide: 2, spreadBpsPerSide: 1, execution: "maker" },
};

export const roundTripBps = (c: CostModel) =>
  2 * (c.feeBpsPerSide + c.slippageBpsPerSide + c.spreadBpsPerSide);
/**
 * Execution venue for the cost model. Price data always comes from Kraken; the
 * broker only changes what a round trip costs, so the same signal can be
 * priced for the account that will actually take it. BROKER=exness|kraken.
 */
export type Broker = "kraken" | "exness";
export const BROKERS: Record<Broker, { label: string; defaultBps: number; bps: Record<string, number>; note: string }> = {
  kraken: {
    label: "Kraken",
    defaultBps: 58,
    bps: { BTC: 58, ETH: 58, BNB: 58, XAU: 58, EUR: 58 },
    note: "taker 26bps + slippage 2 + spread 1 per side, measured from the live books",
  },
  exness: {
    label: "Exness",
    defaultBps: 3,
    bps: { XAU: 2.5, XAG: 4, BTC: 15, ETH: 15, BNB: 15, EUR: 1.5, US500: 2.5, NAS100: 2.5 },
    note: "retail spread per round trip: gold 2.5bps, FX 1.5, indices 2.5, crypto 15",
  },
};
export const activeBroker = (): Broker => (process.env.BROKER === "kraken" ? "kraken" : "exness");
export const brokerBps = (asset: string, broker: Broker = activeBroker()) =>
  BROKERS[broker].bps[asset] ?? BROKERS[broker].defaultBps;
export const brokerCost = (asset: string, broker: Broker = activeBroker()): CostModel => {
  const bps = brokerBps(asset, broker);
  return { feeBpsPerSide: bps / 2, slippageBpsPerSide: 0, spreadBpsPerSide: 0, execution: "taker" };
};


export type Plan = {
  side: Side;
  entry: number;
  stop: number;
  target: number;
  rule: string;
};

export type StrategyDef = {
  id: string;
  labelAr: string;
  /** Minimum bars needed before the rule can speak. */
  minBars: number;
  plan: (bars: Bar[], frame: number, ctx?: { asset?: string }) => Plan | null;
};

const atrOf = (bars: Bar[], frame: number) => {
  const a = analyze(bars, frame);
  return a && Number.isFinite(a.atr) && a.atr > 0 ? a : null;
};

const clampDp = (v: number, frame: number) => (frame >= 1440 ? 2 : 4);

const mk = (side: Side, entry: number, risk: number, rr: number, rule: string): Plan => ({
  side,
  entry,
  stop: side === "BUY" ? entry - risk : entry + risk,
  target: side === "BUY" ? entry + rr * risk : entry - rr * risk,
  rule,
});

/** EMA20 crosses above EMA50 → long; crosses below → short. Exit 2R / stop 2*ATR. */
const emaCross: StrategyDef = {
  id: "EMA20x50-v1",
  labelAr: "تقاطع EMA 20/50",
  minBars: 60,
  plan(bars, frame) {
    const a = atrOf(bars, frame);
    if (!a || bars.length < 60) return null;
    const closes = bars.map((b) => Number(b.close));
    const fast = ema(closes, 20);
    const slow = ema(closes, 50);
    if (fast.length < 2 || slow.length < 2) return null;
    const f1 = fast.at(-1)!;
    const f0 = fast.at(-2)!;
    const s1 = slow.at(-1)!;
    const s0 = slow.at(-2)!;
    const px = closes.at(-1)!;
    if (f0 <= s0 && f1 > s1) return mk("BUY", px, 2 * a.atr, 2, `${this.id}: EMA20 crossed above EMA50`);
    if (f0 >= s0 && f1 < s1) return mk("SELL", px, 2 * a.atr, 2, `${this.id}: EMA20 crossed below EMA50`);
    return null;
  },
};

/** 20-bar Donchian breakout, exit on the 10-bar channel / 2R, stop 2*ATR. */
const donchian: StrategyDef = {
  id: "DONCHIAN20x10-v1",
  labelAr: "اختراق قناة دونشيان 20/10",
  minBars: 60,
  plan(bars, frame) {
    const a = atrOf(bars, frame);
    if (!a || bars.length < 60) return null;
    const highs = bars.map((b) => Number(b.high));
    const lows = bars.map((b) => Number(b.low));
    const px = Number(bars.at(-1)!.close);
    const hi = Math.max(...highs.slice(-21, -1));
    const lo = Math.min(...lows.slice(-21, -1));
    if (px > hi) return mk("BUY", px, 2 * a.atr, 2, `${this.id}: close broke the 20-bar high`);
    if (px < lo) return mk("SELL", px, 2 * a.atr, 2, `${this.id}: close broke the 20-bar low`);
    return null;
  },
};

/** RSI mean reversion: RSI<30 in an EMA50 uptrend → long, RSI>70 in downtrend → short. */
const rsiMeanRev: StrategyDef = {
  id: "RSI_MEANREV14-v1",
  labelAr: "ارتداد RSI 14",
  minBars: 60,
  plan(bars, frame) {
    const a = atrOf(bars, frame);
    if (!a) return null;
    const closes = bars.map((b) => Number(b.close));
    const value = rsi(closes);
    if (value === null) return null;
    const px = closes.at(-1)!;
    if (value < 30 && a.trend >= 0) return mk("BUY", px, 1.5 * a.atr, 2, `${this.id}: RSI ${value.toFixed(1)} oversold`);
    if (value > 70 && a.trend <= 0) return mk("SELL", px, 1.5 * a.atr, 2, `${this.id}: RSI ${value.toFixed(1)} overbought`);
    return null;
  },
};

/** MACD trend: MACD>signal in an uptrend → long, mirrored for shorts. */
const macdTrend: StrategyDef = {
  id: "MACD_TREND-v1",
  labelAr: "اتجاه MACD",
  minBars: 60,
  plan(bars, frame) {
    const a = atrOf(bars, frame);
    if (!a) return null;
    const px = Number(bars.at(-1)!.close);
    if (a.trend === 1 && a.macd > a.signal) return mk("BUY", px, 2 * a.atr, 2, `${this.id}: MACD above signal in uptrend`);
    if (a.trend === -1 && a.macd < a.signal) return mk("SELL", px, 2 * a.atr, 2, `${this.id}: MACD below signal in downtrend`);
    return null;
  },
};

/** DUAL_MACD_REGIME-v2 — MACD regime switch with EMA100 filter and no-chase cap. */
const dualMacdRegime: StrategyDef = {
  id: "DUAL_MACD_REGIME-v2",
  labelAr: "نظام MACD المزدوج",
  minBars: 110,
  plan(bars, frame) {
    const a = atrOf(bars, frame);
    if (!a || bars.length < 110) return null;
    const closes = bars.map((b) => Number(b.close));
    const ema100 = ema(closes, 100).at(-1);
    if (!ema100) return null;
    const px = closes.at(-1)!;
    const dist = Math.abs(px - ema100) / a.atr;
    if (dist > 2.2) return null; // no chasing
    if (px > ema100 && a.macd > a.signal) return mk("BUY", px, 2 * a.atr, 2, `${this.id}: price above EMA100, MACD>signal, dist ${dist.toFixed(2)}ATR`);
    if (px < ema100 && a.macd < a.signal) return mk("SELL", px, 2 * a.atr, 2, `${this.id}: price below EMA100, MACD<signal, dist ${dist.toFixed(2)}ATR`);
    return null;
  },
};

/** ema-trend-rsi-pullback-v1 — the original candidate. */
const emaPullback: StrategyDef = {
  id: "ema-trend-rsi-pullback-v1",
  labelAr: "ترند EMA مع ارتداد RSI",
  minBars: 60,
  plan(bars, frame) {
    const a = atrOf(bars, frame);
    if (!a) return null;
    const px = Number(bars.at(-1)!.close);
    if (a.trend === 1 && a.macd > a.signal && a.rsi >= 45 && a.rsi <= 68)
      return mk("BUY", px, 1.5 * a.atr, 2, `${this.id}: trend up, MACD>signal, RSI ${a.rsi.toFixed(1)}`);
    if (a.trend === -1 && a.macd < a.signal && a.rsi >= 32 && a.rsi <= 55)
      return mk("SELL", px, 1.5 * a.atr, 2, `${this.id}: trend down, MACD<signal, RSI ${a.rsi.toFixed(1)}`);
    return null;
  },
};

/** DUAL_DONCHIAN_VOL-v2 — Donchian breakout with volume and trend filters. */
const dualDonchian: StrategyDef = {
  id: "DUAL_DONCHIAN_VOL-v2",
  labelAr: "دونشيان مزدوج مع الفوليوم",
  minBars: 110,
  plan(bars, frame) {
    const a = atrOf(bars, frame);
    if (!a || bars.length < 110) return null;
    const highs = bars.map((b) => Number(b.high));
    const lows = bars.map((b) => Number(b.low));
    const vols = bars.map((b) => (b.volume ? Number(b.volume) : 0));
    const px = Number(bars.at(-1)!.close);
    const hi = Math.max(...highs.slice(-21, -1));
    const lo = Math.min(...lows.slice(-21, -1));
    const avgVol = vols.slice(-21, -1).reduce((s, v) => s + v, 0) / 20;
    const volOk = avgVol > 0 ? (vols.at(-1) ?? 0) >= 1.1 * avgVol : true;
    const dist = Math.abs(px - a.fast) / a.atr;
    if (dist > 2.5) return null;
    if (a.fast > a.slow && px > hi && volOk)
      return mk("BUY", px, 2 * a.atr, 2, `${this.id}: broke 20-bar high in EMA50/100 uptrend, vol>=1.1x`);
    if (a.fast < a.slow && px < lo && volOk)
      return mk("SELL", px, 2 * a.atr, 2, `${this.id}: broke 20-bar low in EMA50/100 downtrend, vol>=1.1x`);
    return null;
  },
};

/** Wilder ATR path over the bars handed in; out[j] belongs to bars[j + n]. */
function atrPath(bars: Bar[], n = 14): number[] {
  const tr: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const h = Number(bars[i].high);
    const l = Number(bars[i].low);
    const pc = Number(bars[i - 1].close);
    tr.push(Math.max(h, pc) - Math.min(l, pc));
  }
  if (tr.length <= n) return [];
  const alpha = 1 / n;
  let prev = tr.slice(0, n).reduce((a, b) => a + b, 0) / n;
  const out = [prev];
  for (let i = n; i < tr.length; i += 1) {
    prev = alpha * tr[i] + (1 - alpha) * prev;
    out.push(prev);
  }
  return out;
}

/**
 * Volatility-regime filter: skip bars whose ATR% sits in the top or bottom
 * decile of the last 250 bars. Cuts both dead chop and panic volatility.
 */
export function volRegimeOk(bars: Bar[]): boolean {
  const closes = bars.map((b) => Number(b.close));
  const atr = atrPath(bars, 14);
  const last = atr.at(-1);
  const lastClose = closes.at(-1);
  if (!last || !(last > 0) || !lastClose) return false;
  const hist: number[] = [];
  for (let j = Math.max(0, atr.length - 250); j < atr.length; j += 1) {
    const barIndex = j + 14;
    if (barIndex < closes.length && atr[j] > 0) hist.push(atr[j] / closes[barIndex]);
  }
  if (hist.length < 100) return false;
  const sorted = [...hist].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.1)];
  // Loss anatomy: entries in the top volatility quartile returned +0.08R
  // versus +0.50R elsewhere, and cutting them improved both halves.
  const hi = sorted[Math.floor(sorted.length * 0.75)];
  const pct = last / lastClose;
  return pct >= lo && pct <= hi;
}

/**
 * Where the current ATR% sits in the last 250 bars, 0..1. Excludes the current
 * bar so the rank is causal.
 */
export function atrPercentileRank(bars: Bar[]): number {
  const closes = bars.map((b) => Number(b.close));
  const atr = atrPath(bars, 14);
  if (atr.length < 100) return NaN;
  const last = atr.at(-1);
  const lastClose = closes.at(-1);
  if (!last || !(last > 0) || !lastClose) return NaN;
  const hist: number[] = [];
  for (let j = Math.max(0, atr.length - 251); j < atr.length - 1; j += 1) {
    const barIndex = j + 14;
    if (barIndex < closes.length && atr[j] > 0 && closes[barIndex] > 0) hist.push(atr[j] / closes[barIndex]);
  }
  if (hist.length < 100) return NaN;
  const pct = last / lastClose;
  return hist.filter((x) => x < pct).length / hist.length;
}

/**
 * Donchian 20/10 with the two filters that survived the long-history test:
 * trades only with the 200-EMA trend and only inside the normal volatility band.
 * Candidate only — 35 daily trades on gold, not a certified edge.
 */
const donchianVolRegime: StrategyDef = {
  id: "DONCHIAN20x10-VOLREGIME-v1",
  labelAr: "دونشيان 20/10 + فلتر اتجاه وتقلب",
  minBars: 270,
  plan: (bars, frame) => {
    const base = donchian.plan(bars, frame);
    if (!base) return null;
    const closes = bars.map((b) => Number(b.close));
    const last = closes.at(-1);
    const trend = ema(closes, 200).at(-1);
    if (last === undefined || trend === undefined || !Number.isFinite(trend)) return null;
    // EMA200 must also be sloping in the trade's direction (20 bars back).
    const trendPath = ema(closes, 200);
    const trendBack = trendPath.at(-21);
    if (!trendBack || !Number.isFinite(trendBack)) return null;
    if (base.side === "BUY" && !(last > trend && trend > trendBack)) return null;
    if (base.side === "SELL" && !(last < trend && trend < trendBack)) return null;
    if (!volRegimeOk(bars)) return null;

    // CLV: the breakout bar must close in the top (buy) or bottom (sell) third
    // of its range — a long rejection wick is the classic fakeout.
    const bar = bars.at(-1)!;
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const range = high - low;
    if (!(range > 0)) return null;
    const clv = base.side === "BUY" ? (close - low) / range : (high - close) / range;
    if (clv < 0.65) return null;

    // Anti-extension: do not chase a breakout already more than one ATR past
    // the prior channel — the stop would sit behind a re-test.
    const atr = atrPath(bars, 14).at(-1);
    if (!atr || !(atr > 0)) return null;
    const prior = bars.slice(-21, -1);
    if (!prior.length) return null;
    const priorHigh = Math.max(...prior.map((b) => Number(b.high)));
    const priorLow = Math.min(...prior.map((b) => Number(b.low)));
    if (base.side === "BUY" && close - priorHigh > atr) return null;
    if (base.side === "SELL" && priorLow - close > atr) return null;

    return {
      ...base,
      rule: `${base.rule} · مع اتجاه EMA200 · تقلب طبيعي · إغلاق قوي (CLV≥0.65) · بدون مطاردة · بعد +1R: الوقف على الدخول ثم تتبّع 1.5×ATR`,
    };
  },
};

/**
 * Classic turtle: enter on a 55-day channel breakout, stop at 2N (N = 20-day
 * ATR), exit on the opposite 20-day channel. Long and short.
 * Candidate only, and only where the long-history test held up.
 */
const turtle55: StrategyDef = {
  id: "TURTLE55-v1",
  labelAr: "تيرتل 55/20",
  minBars: 60,
  plan: (bars, frame, ctx) => {
    if (bars.length < 56) return null;
    // Volatility gate, per asset. Skipping entries whose ATR% sits in the top
    // 15% of the last 250 bars improves crypto in both halves of the data
    // (BTC IS +0.274 -> +0.420R, OOS +0.479 -> +0.496R; ETH IS +0.272 ->
    // +0.461R, OOS +0.274 -> +0.559R). Gold does not improve (IS +0.491 ->
    // +0.404R, OOS unchanged), so the gate stays off for it.
    if (ctx?.asset === "BTC" || ctx?.asset === "ETH") {
      const rank = atrPercentileRank(bars);
      if (Number.isFinite(rank) && rank > 0.85) return null;
    }
    const closes = bars.map((b) => Number(b.close));
    const last = closes.at(-1);
    if (!last) return null;
    const window = bars.slice(-56, -1);
    const hi55 = Math.max(...window.map((b) => Number(b.high)));
    const lo55 = Math.min(...window.map((b) => Number(b.low)));
    const n = atrPath(bars, 20).at(-1);
    if (!n || !(n > 0)) return null;
    const risk = 2 * n;
    // BTC only: the close location of the breakout bar separates the breaks that
    // hold from the ones that fail (EXP-016). Measured on BTC daily the channel
    // exit goes +0.430 -> +0.541R and the 2R variant +0.488 -> +0.571R, better in
    // both halves and keeping about 90% of the trades. ETH and gold do not improve.
    if (ctx?.asset === "BTC") {
      const lastBar = bars.at(-1)!;
      const rng = Number(lastBar.high) - Number(lastBar.low);
      if (!(rng > 0)) return null;
      const clv = last > hi55 ? (last - Number(lastBar.low)) / rng : (Number(lastBar.high) - last) / rng;
      if (clv < 0.65) return null;
    }
    // Gold only: a 55-day breakout that has barely cleared the channel (less
    // than a quarter ATR past it) is where most of the remaining losses sit.
    // Measured on GC=F 5y the gate lifts the in-sample half from +0.491R to
    // +0.677R and the out-of-sample half from +0.153R to +0.294R, and the
    // PAXG spot cross-check agrees (+0.868R -> +1.177R). It does not hold on
    // BTC or ETH, so it is not applied there.
    let goldSuffix = "";
    if (ctx?.asset === "XAU") {
      const atr14 = atrPath(bars, 14).at(-1);
      if (atr14 && atr14 > 0) {
        const ext = last > hi55 ? (last - hi55) / atr14 : (lo55 - last) / atr14;
        if (!(ext >= 0.25)) return null;
        goldSuffix = " · اختراق ≥0.25 ATR";
      }
    }
    if (last > hi55)
      return {
        side: "BUY",
        entry: last,
        stop: last - risk,
        target: last + 2 * risk,
        rule: `اختراق أعلى 55 يوم · وقف 2N · خروج على أدنى 20 يوم${goldSuffix}`,
      };
    if (last < lo55)
      return {
        side: "SELL",
        entry: last,
        stop: last + risk,
        target: last - 2 * risk,
        rule: `اختراق أدنى 55 يوم · وقف 2N · خروج على أعلى 20 يوم${goldSuffix}`,
      };
    return null;
  },
};

/**
 * TURTLE55 with a fixed 2R target instead of the 20-bar channel exit (EXP-013).
 * Same 55-bar breakout and 2xATR14 stop; on BTC daily this was the only setting
 * in a 48-configuration grid that held in both halves and under doubled cost:
 * 36 trades, +0.487R net, IS +0.427 / OOS +0.624, t=1.92.
 */
const turtle55Fixed2R: StrategyDef = {
  id: "TURTLE55-2R-v1",
  labelAr: "تيرتل 55 مع هدف 2R",
  minBars: 60,
  plan: (bars, _frame, ctx) => {
    if (bars.length < 56) return null;
    const closes = bars.map((b) => Number(b.close));
    const last = closes.at(-1);
    if (!last) return null;
    const window = bars.slice(-56, -1);
    const hi55 = Math.max(...window.map((b) => Number(b.high)));
    const lo55 = Math.min(...window.map((b) => Number(b.low)));
    const n = atrPath(bars, 14).at(-1);
    if (!n || !(n > 0)) return null;
    // BTC only: the close location of the breakout bar separates the breaks that
    // hold from the ones that fail (EXP-016). Measured on BTC daily the channel
    // exit goes +0.430 -> +0.541R and the 2R variant +0.488 -> +0.571R, better in
    // both halves and keeping about 90% of the trades. ETH and gold do not improve.
    if (ctx?.asset === "BTC") {
      const lastBar = bars.at(-1)!;
      const rng = Number(lastBar.high) - Number(lastBar.low);
      if (!(rng > 0)) return null;
      const clv = last > hi55 ? (last - Number(lastBar.low)) / rng : (Number(lastBar.high) - last) / rng;
      if (clv < 0.65) return null;
    }
    const risk = 2 * n;
    if (last > hi55)
      return {
        side: "BUY",
        entry: last,
        stop: last - risk,
        target: last + 2 * risk,
        rule: "اختراق أعلى 55 شمعة · وقف 2N (ATR14) · هدف 2R ثابت · بدون خروج بالقناة",
      };
    if (last < lo55)
      return {
        side: "SELL",
        entry: last,
        stop: last + risk,
        target: last - 2 * risk,
        rule: "اختراق أدنى 55 شمعة · وقف 2N (ATR14) · هدف 2R ثابت · بدون خروج بالقناة",
      };
    return null;
  },
};

export const STRATEGIES: StrategyDef[] = [
  emaPullback,
  dualDonchian,
  dualMacdRegime,
  emaCross,
  donchian,
  rsiMeanRev,
  macdTrend,
  donchianVolRegime,
  turtle55,
  turtle55Fixed2R,
];

export const strategyById = (id: string) => STRATEGIES.find((s) => s.id === id);

export type Stats = {
  strategy: string;
  asset: string;
  frame: number;
  grossR: number;
  netR: number;
  trades: number;
  winRate: number;
  tStat: number;
  maxDrawdownR: number;
  oosTrades: number;
  oosNetR: number;
  period: string;
  source: string;
  certified: boolean;
};

export type BacktestOutput = Omit<Stats, "certified" | "source"> & { gapLosses: number };

/**
 * Causal backtest: indicators only from bars before the entry bar, entry at the
 * next open, stop checked before target in the same bar, gaps fill at the open.
 */
export function backtestStrategy(
  bars: Bar[],
  strategy: StrategyDef,
  asset: string,
  frame: number,
  costs: CostModel = COSTS.taker,
): BacktestOutput {
  const gross: number[] = [];
  const net: number[] = [];
  let gaps = 0;
  let open: { side: Side; entry: number; stop: number; target: number } | null = null;
  const costBps = roundTripBps(costs);

  for (let i = strategy.minBars; i < bars.length - 1; i++) {
    const bar = bars[i];
    if (open) {
      const stopHit = open.side === "BUY" ? Number(bar.low) <= open.stop : Number(bar.high) >= open.stop;
      const targetHit = open.side === "BUY" ? Number(bar.high) >= open.target : Number(bar.low) <= open.target;
      if (stopHit) {
        const gapOpen = Number(bar.open);
        const gapped = open.side === "BUY" ? gapOpen < open.stop : gapOpen > open.stop;
        if (gapped) gaps++;
        const fill = gapped ? gapOpen : open.stop;
        const risk = Math.abs(open.entry - open.stop) || 1;
        const g = (open.side === "BUY" ? fill - open.entry : open.entry - fill) / risk;
        const c = (open.entry * costBps) / 10000 / risk;
        gross.push(g);
        net.push(g - c);
        open = null;
        continue;
      }
      if (targetHit) {
        const risk = Math.abs(open.entry - open.stop) || 1;
        const g = (open.side === "BUY" ? open.target - open.entry : open.entry - open.target) / risk;
        const c = (open.entry * costBps) / 10000 / risk;
        gross.push(g);
        net.push(g - c);
        open = null;
        continue;
      }
      continue;
    }
    const history = bars.slice(0, i + 1);
    const plan = strategy.plan(history, frame, { asset });
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = Number(next.open);
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0)) continue;
    open = {
      side: plan.side,
      entry,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
    };
  }

  const stats = (xs: number[]) => {
    const n = xs.length;
    const mean = n ? xs.reduce((s, x) => s + x, 0) / n : 0;
    const sd = n > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 0;
    let peak = 0;
    let eq = 0;
    let dd = 0;
    for (const x of xs) {
      eq += x;
      peak = Math.max(peak, eq);
      dd = Math.max(dd, peak - eq);
    }
    return { n, mean, sd, dd, wins: xs.filter((x) => x > 0).length };
  };
  const g = stats(gross);
  const n = stats(net);

  return {
    strategy: strategy.id,
    asset,
    frame,
    grossR: +g.mean.toFixed(3),
    netR: +n.mean.toFixed(3),
    trades: n.n,
    winRate: n.n ? +((100 * n.wins) / n.n).toFixed(1) : 0,
    tStat: n.n > 1 && n.sd > 0 ? +(n.mean / (n.sd / Math.sqrt(n.n))).toFixed(2) : 0,
    maxDrawdownR: +n.dd.toFixed(2),
    oosTrades: 0,
    oosNetR: 0,
    period: `${new Date(bars[0].time * 1000).toISOString().slice(0, 10)}..${new Date(bars[bars.length - 1].time * 1000).toISOString().slice(0, 10)}`,
    gapLosses: gaps,
  };
}

/** Reference levels used to describe a strategy's current stance when no entry fires. */
export function referenceLevels(bars: Bar[], frame: number) {
  const a = analyze(bars, frame);
  const highs = bars.map((b) => Number(b.high));
  const lows = bars.map((b) => Number(b.low));
  const closes = bars.map((b) => Number(b.close));
  return {
    price: closes.at(-1) ?? null,
    hi20: highs.length >= 21 ? Math.max(...highs.slice(-21, -1)) : null,
    lo20: lows.length >= 21 ? Math.min(...lows.slice(-21, -1)) : null,
    ema20: a?.fast ?? null,
    ema50: a?.slow ?? null,
    ema100: closes.length >= 100 ? ema(closes, 100).at(-1) ?? null : null,
    atr: a?.atr ?? null,
    trend: a?.trend ?? 0,
    rsi: a?.rsi ?? null,
    bars: bars.length,
  };
}
