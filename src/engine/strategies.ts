import { Bar, D } from "./core";
import { ema, rsi } from "./analysis";

export const STRATEGY_IDS = [
  "EMA20x50-v1",
  "DONCHIAN20x10-v1",
  "RSI_MEANREV14-v1",
  "MACD_TREND-v1",
] as const;
export type StrategyId = (typeof STRATEGY_IDS)[number];

export type StrategyMeta = {
  id: StrategyId;
  version: number;
  status: "RESEARCH_ONLY";
  assets: ReadonlyArray<"BTC" | "EUR">;
  production: false;
  nameAr: string;
  nameEn: string;
  descriptionAr: string;
  descriptionEn: string;
};

export const STRATEGY_CATALOG: readonly StrategyMeta[] = [
  {
    id: "EMA20x50-v1",
    version: 1,
    status: "RESEARCH_ONLY",
    assets: ["BTC", "EUR"],
    production: false,
    nameAr: "تقاطع المتوسطات EMA 20/50",
    nameEn: "EMA 20/50 Crossover",
    descriptionAr:
      "دخول شراء عند افتتاح الشمعة التالية بعد تقاطع EMA20 فوق EMA50، وخروج عند هبوطه تحت EMA50.",
    descriptionEn:
      "Long at next open after EMA20 crosses above EMA50; exit when EMA20 falls below EMA50.",
  },
  {
    id: "DONCHIAN20x10-v1",
    version: 1,
    status: "RESEARCH_ONLY",
    assets: ["BTC", "EUR"],
    production: false,
    nameAr: "اختراق قناة دونشيان 20/10",
    nameEn: "Donchian 20/10 Breakout",
    descriptionAr:
      "دخول شراء عند اختراق إغلاق الشمعة لأعلى قمة 20 شمعة سابقة، وخروج عند كسر أدنى قاع 10 شموع سابقة.",
    descriptionEn:
      "Long when close breaks above prior 20-bar high; exit when close breaks below prior 10-bar low.",
  },
  {
    id: "RSI_MEANREV14-v1",
    version: 1,
    status: "RESEARCH_ONLY",
    assets: ["BTC", "EUR"],
    production: false,
    nameAr: "ارتداد القوة النسبية RSI 14",
    nameEn: "RSI 14 Mean Reversion",
    descriptionAr:
      "دخول شراء بعد عودة مؤشر Wilder RSI(14) فوق 30 من منطقة التشبع البيعي، وخروج عند بلوغ 60.",
    descriptionEn:
      "Long when Wilder RSI(14) recovers back above 30; exit when RSI reaches 60 or above.",
  },
  {
    id: "MACD_TREND-v1",
    version: 1,
    status: "RESEARCH_ONLY",
    assets: ["BTC", "EUR"],
    production: false,
    nameAr: "زخم MACD مع فلتر EMA 50",
    nameEn: "MACD Momentum + EMA 50 Filter",
    descriptionAr:
      "دخول شراء عند تحول هيستوجرام MACD(12,26,9) إلى موجب أعلى EMA50، وخروج عند تحوله لسالب.",
    descriptionEn:
      "Long when MACD(12,26,9) histogram turns positive above EMA50; exit when histogram turns negative.",
  },
] as const;

export type TradeRecord = {
  entered: number;
  exited: number;
  buy: string;
  sell: string;
  net: string;
  exitReason: "SIGNAL" | "STOP_LOSS" | "TAKE_PROFIT";
  barsHeld: number;
};

export type PerformanceMetrics = {
  winRatePct: string | null;
  profitFactor: string | null;
  expectancy: string | null;
  avgWin: string | null;
  avgLoss: string | null;
  maxConsecutiveLosses: number;
  sharpe: string | null;
  sortino: string | null;
  recoveryFactor: string | null;
  exposurePct: string;
  equityCurve: Array<{ time: number; equity: string }>;
};

export type StrategyRunResult = {
  status: "INSUFFICIENT_VALIDATION";
  strategy: StrategyId;
  frame: number;
  costBps: number;
  from: number;
  to: number;
  count: number;
  trades: TradeRecord[];
  wins: number;
  drawdown: string;
  net: string;
  openExcluded: boolean;
  metrics: PerformanceMetrics;
  stopAtrMult: number | null;
  targetAtrMult: number | null;
};

function computeAtrSeries(bars: Bar[], period = 14): Array<number | null> {
  const out: Array<number | null> = Array(bars.length).fill(null);
  if (bars.length <= period) return out;
  const tr = bars
    .slice(1)
    .map((b, i) =>
      Math.max(
        +b.high - +b.low,
        Math.abs(+b.high - +bars[i].close),
        Math.abs(+b.low - +bars[i].close),
      ),
    );
  const smoothed = ema(tr, period, 1 / period);
  smoothed.forEach((v, i) => {
    out[i + period] = v;
  });
  return out;
}

function buildMetrics(
  trades: TradeRecord[],
  totalBars: number,
  frame: number,
  net: InstanceType<typeof D>,
  drawdown: InstanceType<typeof D>,
  startTime: number,
): PerformanceMetrics {
  const heldBars = trades.reduce((s, t) => s + t.barsHeld, 0);
  const exposurePct = totalBars
    ? new D(heldBars).div(totalBars).mul(100).toFixed(1)
    : "0.0";

  const equityCurve: Array<{ time: number; equity: string }> = [
    { time: startTime, equity: "0" },
  ];
  let running = new D(0);
  let grossWin = new D(0);
  let grossLoss = new D(0);
  let winCount = 0;
  let lossCount = 0;
  let consecLoss = 0;
  let maxConsecLoss = 0;
  const nets: number[] = [];

  for (const t of trades) {
    const n = new D(t.net);
    nets.push(Number(t.net));
    running = running.add(n);
    equityCurve.push({ time: t.exited, equity: running.toFixed(4) });
    if (n.gt(0)) {
      grossWin = grossWin.add(n);
      winCount++;
      consecLoss = 0;
    } else if (n.lt(0)) {
      grossLoss = grossLoss.add(n.abs());
      lossCount++;
      consecLoss++;
      if (consecLoss > maxConsecLoss) maxConsecLoss = consecLoss;
    }
  }

  let sharpe: string | null = null;
  let sortino: string | null = null;
  if (nets.length >= 2) {
    const m = nets.reduce((a, b) => a + b, 0) / nets.length;
    const variance =
      nets.reduce((s, x) => s + (x - m) ** 2, 0) / (nets.length - 1);
    const std = Math.sqrt(variance);
    const barsPerYear = (365 * 24 * 60) / frame;
    const tradesPerYear = Math.max(
      1,
      (nets.length / Math.max(1, totalBars)) * barsPerYear,
    );
    const factor = Math.sqrt(tradesPerYear);
    if (std > 0) sharpe = ((m / std) * factor).toFixed(2);
    const downside = nets.filter((x) => x < 0);
    if (downside.length >= 1) {
      const ddVar =
        downside.reduce((s, x) => s + x * x, 0) / nets.length;
      const ddStd = Math.sqrt(ddVar);
      if (ddStd > 0) sortino = ((m / ddStd) * factor).toFixed(2);
    }
  }

  return {
    winRatePct: trades.length
      ? new D(winCount).div(trades.length).mul(100).toFixed(1)
      : null,
    profitFactor: grossLoss.gt(0)
      ? grossWin.div(grossLoss).toFixed(2)
      : grossWin.gt(0)
        ? "INF"
        : null,
    expectancy: trades.length ? net.div(trades.length).toFixed(4) : null,
    avgWin: winCount ? grossWin.div(winCount).toFixed(4) : null,
    avgLoss: lossCount ? grossLoss.div(lossCount).negated().toFixed(4) : null,
    maxConsecutiveLosses: maxConsecLoss,
    sharpe,
    sortino,
    recoveryFactor: drawdown.gt(0) ? net.div(drawdown).toFixed(2) : null,
    exposurePct,
    equityCurve,
  };
}

/**
 * Strictly causal chronological simulator supporting all 4 research strategies
 * plus optional conservative ATR stop-loss and take-profit execution.
 * Worst-case intra-bar rule: if BOTH stop and target hit in the same bar, stop executes first.
 */
export function runStrategy(
  input: Bar[],
  frame: number,
  costBps: number,
  strategy: StrategyId = "EMA20x50-v1",
  opts: { stopAtrMult?: number | null; targetAtrMult?: number | null } = {},
): StrategyRunResult {
  const bars = input.filter((b) => b.confirmed);
  if (
    bars.length < 100 ||
    bars.some((b, i) => i && b.time - bars[i - 1].time !== frame * 60) ||
    !Number.isInteger(costBps) ||
    costBps < 1 ||
    costBps > 500
  ) {
    throw new Error("invalid history or costs");
  }

  const closes = bars.map((b) => +b.close);
  const rate = new D(costBps).div(10000);
  const stopMult =
    opts.stopAtrMult && opts.stopAtrMult > 0 ? opts.stopAtrMult : null;
  const targetMult =
    opts.targetAtrMult && opts.targetAtrMult > 0 ? opts.targetAtrMult : null;
  const atrs = stopMult || targetMult ? computeAtrSeries(bars, 14) : [];

  // Precompute causal indicator arrays aligned to bar index `k` (uses data <= k ONLY)
  const fast20: Array<number | null> = Array(bars.length).fill(null);
  const slow50: Array<number | null> = Array(bars.length).fill(null);
  ema(closes, 20).forEach((v, i) => (fast20[i + 19] = v));
  ema(closes, 50).forEach((v, i) => (slow50[i + 49] = v));

  const macdHist: Array<number | null> = Array(bars.length).fill(null);
  if (strategy === "MACD_TREND-v1") {
    const e12 = ema(closes, 12).slice(14);
    const e26 = ema(closes, 26);
    const macd = e26.map((x, i) => e12[i] - x);
    const sig = ema(macd, 9);
    sig.forEach((s, i) => {
      const barIdx = 25 + 8 + i;
      macdHist[barIdx] = macd[i + 8] - s;
    });
  }

  const rsiSeries: Array<number | null> = Array(bars.length).fill(null);
  if (strategy === "RSI_MEANREV14-v1") {
    for (let i = 15; i < bars.length; i++) {
      rsiSeries[i] = rsi(closes.slice(0, i + 1), 14);
    }
  }

  let entry: null | {
    at: number;
    idx: number;
    fill: InstanceType<typeof D>;
    stop: InstanceType<typeof D> | null;
    target: InstanceType<typeof D> | null;
  } = null;
  let equity = new D(0);
  let peak = new D(0);
  let drawdown = new D(0);
  let wins = 0;
  const trades: TradeRecord[] = [];

  for (let i = 51; i < bars.length; i++) {
    const bar = bars[i];
    if (bar.count === 0) continue;

    // Signal evaluated ONLY on completed bar i-1 (zero lookahead)
    const sigIdx = i - 1;
    const prevIdx = i - 2;
    const open = new D(bar.open);

    // 1. Check conservative intra-bar stop/target before signal exit
    if (entry && (entry.stop || entry.target)) {
      const low = new D(bar.low);
      const high = new D(bar.high);
      const stopHit = entry.stop && low.lte(entry.stop);
      const targetHit = entry.target && high.gte(entry.target);
      if (stopHit || targetHit) {
        const rawExit = stopHit ? entry.stop! : entry.target!;
        // Gap-through worst-case open fill when opening past stop/target
        const execPrice = stopHit
          ? D.min(open, rawExit)
          : D.max(open, rawExit);
        const exitFill = execPrice.mul(new D(1).sub(rate));
        const net = exitFill.minus(entry.fill);
        equity = equity.add(net);
        peak = D.max(peak, equity);
        drawdown = D.max(drawdown, peak.sub(equity));
        if (net.gt(0)) wins++;
        trades.push({
          entered: entry.at,
          exited: bar.time,
          buy: entry.fill.toFixed(),
          sell: exitFill.toFixed(),
          net: net.toFixed(),
          exitReason: stopHit ? "STOP_LOSS" : "TAKE_PROFIT",
          barsHeld: i - entry.idx,
        });
        entry = null;
        continue;
      }
    }

    let enterSignal = false;
    let exitSignal = false;

    if (strategy === "EMA20x50-v1") {
      const f = fast20[sigIdx],
        s = slow50[sigIdx],
        pf = fast20[prevIdx],
        ps = slow50[prevIdx];
      if (f !== null && s !== null && pf !== null && ps !== null) {
        enterSignal = f > s && pf <= ps;
        exitSignal = f < s;
      }
    } else if (strategy === "DONCHIAN20x10-v1") {
      if (sigIdx >= 20) {
        const prev20High = Math.max(
          ...bars.slice(sigIdx - 20, sigIdx).map((b) => +b.high),
        );
        const prev10Low = Math.min(
          ...bars.slice(sigIdx - 10, sigIdx).map((b) => +b.low),
        );
        enterSignal = +bars[sigIdx].close > prev20High;
        exitSignal = +bars[sigIdx].close < prev10Low;
      }
    } else if (strategy === "RSI_MEANREV14-v1") {
      const cur = rsiSeries[sigIdx],
        prev = rsiSeries[prevIdx];
      if (cur !== null && prev !== null) {
        enterSignal = prev <= 30 && cur > 30;
        exitSignal = cur >= 60;
      }
    } else if (strategy === "MACD_TREND-v1") {
      const h = macdHist[sigIdx],
        ph = macdHist[prevIdx],
        s = slow50[sigIdx];
      if (h !== null && ph !== null && s !== null) {
        enterSignal = ph <= 0 && h > 0 && +bars[sigIdx].close > s;
        exitSignal = h < 0;
      }
    }

    if (!entry && enterSignal) {
      const fill = open.mul(rate.add(1));
      const atr = atrs[sigIdx];
      const stop =
        stopMult && atr && atr > 0
          ? D.max(new D("0.00000001"), open.sub(new D(atr).mul(stopMult)))
          : null;
      const target =
        targetMult && atr && atr > 0
          ? open.add(new D(atr).mul(targetMult))
          : null;
      entry = { at: bar.time, idx: i, fill, stop, target };
    } else if (entry && exitSignal) {
      const exit = open.mul(new D(1).sub(rate));
      const net = exit.minus(entry.fill);
      equity = equity.add(net);
      peak = D.max(peak, equity);
      drawdown = D.max(drawdown, peak.sub(equity));
      if (net.gt(0)) wins++;
      trades.push({
        entered: entry.at,
        exited: bar.time,
        buy: entry.fill.toFixed(),
        sell: exit.toFixed(),
        net: net.toFixed(),
        exitReason: "SIGNAL",
        barsHeld: i - entry.idx,
      });
      entry = null;
    }
  }

  return {
    status: "INSUFFICIENT_VALIDATION",
    strategy,
    frame,
    costBps,
    from: bars[0].time,
    to: bars[bars.length - 1].time,
    count: bars.length,
    trades,
    wins,
    drawdown: drawdown.toFixed(),
    net: equity.toFixed(),
    openExcluded: entry !== null,
    stopAtrMult: stopMult,
    targetAtrMult: targetMult,
    metrics: buildMetrics(
      trades,
      bars.length,
      frame,
      equity,
      drawdown,
      bars[0].time,
    ),
  };
}
