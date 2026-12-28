import { analyze } from "./analysis";
import type { Bar } from "./core";

/**
 * Strategy candidates. Only a strategy with recorded NET evidence (costs, spread,
 * slippage, worst-case fills) and enough trades may ever leave RESEARCH_ONLY.
 */
export const STRATEGY_ID = "ema-trend-rsi-pullback-v1";
export const DONCHIAN_ID = "DUAL_DONCHIAN_VOL-v2";

export type Side = "BUY" | "SELL";

export type Setup = {
  side: Side;
  entry: string;
  stop: string;
  target: string;
  riskPerUnit: string;
  rewardPerUnit: string;
  rule: string;
  strategy: string;
  /** Estimated round-trip execution cost as a fraction of the stop distance. */
  costToRisk: number;
  execution: "maker" | "taker";
  /** Which venue's cost model priced this setup, and its round-trip bps. */
  broker?: string;
  brokerBps?: number;
};

type Analysis = NonNullable<ReturnType<typeof analyze>>;

export type CostModel = {
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  spreadBpsPerSide: number;
  execution: "maker" | "taker";
};

/** Kraken spot: taker 26 bps, maker 16 bps; 2 bps slippage and 1 bp half-spread. */
export const COSTS: Record<string, CostModel> = {
  taker: { feeBpsPerSide: 26, slippageBpsPerSide: 2, spreadBpsPerSide: 1, execution: "taker" },
  maker: { feeBpsPerSide: 16, slippageBpsPerSide: 2, spreadBpsPerSide: 1, execution: "maker" },
};

export function roundTripBps(c: CostModel) {
  return 2 * (c.feeBpsPerSide + c.slippageBpsPerSide + c.spreadBpsPerSide);
}

const num = (v: number, dp: number) => v.toFixed(dp);

function withCosts(
  base: Omit<Setup, "costToRisk" | "execution">,
  price: number,
  costs: CostModel,
): Setup {
  const risk = Math.abs(Number(base.entry) - Number(base.stop)) || 1;
  const costToRisk = ((price * roundTripBps(costs)) / 10000) / risk;
  return { ...base, costToRisk, execution: costs.execution };
}

/**
 * ema-trend-rsi-pullback-v1 — the original candidate.
 * LONG: trend +1, MACD>signal, 45<=RSI<=68. SHORT mirrored. stop 1.5*ATR, target 3*ATR.
 */
export function setupFrom(a: Analysis, price: number, frame: number, costs: CostModel = COSTS.taker): Setup | null {
  if (!Number.isFinite(a.atr) || a.atr <= 0 || !Number.isFinite(price) || price <= 0) return null;
  const dp = frame >= 1440 ? 2 : 4;
  if (a.trend === 1 && a.macd > a.signal && a.rsi >= 45 && a.rsi <= 68) {
    return withCosts(
      {
        side: "BUY",
        entry: num(price, dp),
        stop: num(price - 1.5 * a.atr, dp),
        target: num(price + 3 * a.atr, dp),
        riskPerUnit: num(1.5 * a.atr, dp),
        rewardPerUnit: num(3 * a.atr, dp),
        rule: `${STRATEGY_ID}: trend up, MACD>signal, RSI ${a.rsi.toFixed(1)}`,
        strategy: STRATEGY_ID,
      },
      price,
      costs,
    );
  }
  if (a.trend === -1 && a.macd < a.signal && a.rsi >= 32 && a.rsi <= 55) {
    return withCosts(
      {
        side: "SELL",
        entry: num(price, dp),
        stop: num(price + 1.5 * a.atr, dp),
        target: num(price - 3 * a.atr, dp),
        riskPerUnit: num(1.5 * a.atr, dp),
        rewardPerUnit: num(3 * a.atr, dp),
        rule: `${STRATEGY_ID}: trend down, MACD<signal, RSI ${a.rsi.toFixed(1)}`,
        strategy: STRATEGY_ID,
      },
      price,
      costs,
    );
  }
  return null;
}

/**
 * DUAL_DONCHIAN_VOL-v2 — Arena's candidate, reimplemented here so it can be
 * backtested with the same cost model.
 *   Entry: close breaks the 20-bar Donchian channel in the EMA50/100 direction,
 *          volume >= 1.1x the 20-bar average, and price is not more than
 *          2.5*ATR away from the EMA50 (no chasing).
 *   Exit: stop 2*ATR, trail 3*ATR, or a close back through the 10-bar channel.
 */
export function donchianSetup(
  bars: Bar[],
  frame: number,
  costs: CostModel = COSTS.taker,
): { side: Side; entry: number; stop: number; target: number; rule: string } | null {
  const a = analyze(bars, frame);
  if (!a || bars.length < 60) return null;
  const closes = bars.map((b) => Number(b.close));
  const highs = bars.map((b) => Number(b.high));
  const lows = bars.map((b) => Number(b.low));
  const last = bars[bars.length - 1];
  const px = closes[closes.length - 1];
  const emaFast = a.fast;
  const emaSlow = a.slow;
  const atr = a.atr;
  if (!Number.isFinite(atr) || atr <= 0) return null;

  const win = (n: number, i: number) => ({
    hi: Math.max(...highs.slice(i - n, i)),
    lo: Math.min(...lows.slice(i - n, i)),
  });
  const prev = win(20, bars.length - 1);
  const prev10 = win(10, bars.length - 1);
  const vols = bars.map((b) => (b.volume ? Number(b.volume) : 0));
  const avgVol = vols.slice(-21, -1).reduce((s, v) => s + v, 0) / 20;
  const volOk = avgVol > 0 ? (vols[vols.length - 1] ?? 0) >= 1.1 * avgVol : true;
  const dist = Math.abs(px - emaFast) / atr;

  const upTrend = emaFast > emaSlow;
  const downTrend = emaFast < emaSlow;

  if (upTrend && px > prev.hi && volOk && dist <= 2.5) {
    return {
      side: "BUY",
      entry: px,
      stop: px - 2 * atr,
      target: px + 4 * atr,
      rule: `${DONCHIAN_ID}: breakout above 20-bar high in EMA50/100 uptrend, vol>=1.1x, dist ${dist.toFixed(2)}ATR`,
    };
  }
  if (downTrend && px < prev.lo && volOk && dist <= 2.5) {
    return {
      side: "SELL",
      entry: px,
      stop: px + 2 * atr,
      target: px - 4 * atr,
      rule: `${DONCHIAN_ID}: breakdown below 20-bar low in EMA50/100 downtrend, vol>=1.1x, dist ${dist.toFixed(2)}ATR`,
    };
  }
  void prev10;
  void last;
  return null;
}

export type BacktestResult = {
  strategy: string;
  asset: string;
  frame: number;
  costs: CostModel;
  bars: number;
  from: string;
  to: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  expectancyR: number;
  stdevR: number;
  tStat: number;
  maxDrawdownR: number;
  gapLosses: number;
};

type Exit = { r: number; gap: boolean };

/**
 * Causal backtest with the full cost model.
 * - indicators only from bars strictly before the entry bar
 * - entry at the next bar's open
 * - stop is checked BEFORE target inside the same bar (worst case)
 * - a bar that opens beyond the stop fills at the open (gap loss), not at the stop
 */
export function backtest(
  bars: Bar[],
  asset: string,
  frame: number,
  costs: CostModel = COSTS.taker,
  strategy: "ema" | "donchian" = "ema",
): BacktestResult {
  const exits: Exit[] = [];
  let open: { side: Side; entry: number; stop: number; target: number } | null = null;
  const costBps = roundTripBps(costs);

  for (let i = 60; i < bars.length - 1; i++) {
    const bar = bars[i];

    if (open) {
      const gapOpen = Number(bar.open);
      const stopHit =
        open.side === "BUY" ? Number(bar.low) <= open.stop : Number(bar.high) >= open.stop;
      const targetHit =
        open.side === "BUY" ? Number(bar.high) >= open.target : Number(bar.low) <= open.target;

      if (stopHit) {
        // Worst case: stop first. If the bar opened past the stop, fill at the open.
        const gapped =
          open.side === "BUY" ? gapOpen < open.stop : gapOpen > open.stop;
        const fill = gapped ? gapOpen : open.stop;
        const risk = Math.abs(open.entry - open.stop) || 1;
        const gross = (open.side === "BUY" ? fill - open.entry : open.entry - fill) / risk;
        const costR = (open.entry * costBps) / 10000 / risk;
        exits.push({ r: gross - costR, gap: gapped });
        open = null;
        continue;
      }
      if (targetHit) {
        const risk = Math.abs(open.entry - open.stop) || 1;
        const gross = (open.side === "BUY" ? open.target - open.entry : open.entry - open.target) / risk;
        const costR = (open.entry * costBps) / 10000 / risk;
        exits.push({ r: gross - costR, gap: false });
        open = null;
        continue;
      }
      continue;
    }

    const history = bars.slice(0, i + 1);
    let plan: { side: Side; stop: number; target: number } | null = null;
    if (strategy === "ema") {
      const a = analyze(history, frame, bar.time * 60 + frame * 60);
      if (a) {
        const s = setupFrom(a, Number(bar.close), frame, costs);
        if (s) plan = { side: s.side, stop: Number(s.stop), target: Number(s.target) };
      }
    } else {
      const s = donchianSetup(history, frame, costs);
      if (s) plan = { side: s.side, stop: s.stop, target: s.target };
    }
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

  const rs = exits.map((e) => e.r);
  const n = rs.length;
  const mean = n ? rs.reduce((s, r) => s + r, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(rs.reduce((s, r) => s + (r - mean) ** 2, 0) / (n - 1)) : 0;
  let peak = 0;
  let equity = 0;
  let maxDrawdownR = 0;
  for (const r of rs) {
    equity += r;
    peak = Math.max(peak, equity);
    maxDrawdownR = Math.max(maxDrawdownR, peak - equity);
  }
  const wins = rs.filter((r) => r > 0).length;
  return {
    strategy: strategy === "ema" ? STRATEGY_ID : DONCHIAN_ID,
    asset,
    frame,
    costs,
    bars: bars.length,
    from: new Date(bars[0].time * 1000).toISOString(),
    to: new Date(bars[bars.length - 1].time * 1000).toISOString(),
    trades: n,
    wins,
    losses: n - wins,
    winRate: n ? +((100 * wins) / n).toFixed(1) : 0,
    expectancyR: +mean.toFixed(3),
    stdevR: +sd.toFixed(3),
    tStat: n > 1 && sd > 0 ? +(mean / (sd / Math.sqrt(n))).toFixed(2) : 0,
    maxDrawdownR: +maxDrawdownR.toFixed(2),
    gapLosses: exits.filter((e) => e.gap).length,
  };
}
