import { Bar, D } from "./core";
import { runStrategy, StrategyId } from "./strategies";

export type SplitSummary = {
  from: number;
  to: number;
  bars: number;
  trades: number;
  net: string;
  drawdown: string;
  winRatePct: string | null;
};

export type WalkForwardWindow = {
  window: number;
  from: number;
  to: number;
  bars: number;
  trades: number;
  net: string;
  drawdown: string;
  profitable: boolean;
};

export type CostSweepPoint = {
  costBps: number;
  net: string;
  drawdown: string;
  trades: number;
};

export type ValidationReport = {
  strategy: StrategyId;
  frame: number;
  embargoBars: number;
  splits: {
    train: SplitSummary;
    validation: SplitSummary;
    holdout: SplitSummary;
  } | null;
  walkForward: {
    windows: WalkForwardWindow[];
    profitableWindowPct: string;
    totalOosNet: string;
    medianWindowNet: string;
    verdict: "INSUFFICIENT_SAMPLE" | "NEGATIVE_OOS" | "EXPLORATORY_POSITIVE";
  } | null;
  costSweep: CostSweepPoint[];
  breakevenCostBps: number | null;
};

function summarize(res: ReturnType<typeof runStrategy>): SplitSummary {
  return {
    from: res.from,
    to: res.to,
    bars: res.count,
    trades: res.trades.length,
    net: res.net,
    drawdown: res.drawdown,
    winRatePct: res.metrics.winRatePct,
  };
}

/**
 * Chronological Train / Validation / Holdout (60/20/20) split with strict embargo gap
 * plus rolling Walk-Forward evaluation and Cost Sensitivity Sweep.
 */
export function validateStrategy(
  input: Bar[],
  frame: number,
  costBps: number,
  strategy: StrategyId = "EMA20x50-v1",
  opts: {
    embargoBars?: number;
    stopAtrMult?: number | null;
    targetAtrMult?: number | null;
  } = {},
): ValidationReport {
  const bars = input.filter((b) => b.confirmed);
  const embargoBars = opts.embargoBars ?? 5;

  // Cost sensitivity sweep across realistic bps multiples
  const candidates = Array.from(
    new Set(
      [
        costBps,
        Math.round(costBps * 1.5),
        costBps * 2,
        costBps * 3,
      ].filter((c) => c >= 1 && c <= 500),
    ),
  ).sort((a, b) => a - b);

  const costSweep: CostSweepPoint[] = candidates.map((c) => {
    const r = runStrategy(bars, frame, c, strategy, opts);
    return {
      costBps: c,
      net: r.net,
      drawdown: r.drawdown,
      trades: r.trades.length,
    };
  });

  // Approximate breakeven cost (integer bps where net crosses <= 0)
  let breakevenCostBps: number | null = null;
  const baseRun = runStrategy(bars, frame, 1, strategy, opts);
  if (new D(baseRun.net).gt(0)) {
    let lo = 1,
      hi = 500;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const res = runStrategy(bars, frame, mid, strategy, opts);
      if (new D(res.net).gt(0)) lo = mid;
      else hi = mid - 1;
    }
    breakevenCostBps = lo;
  }

  // Chronological 60/20/20 splits with embargo gap (requires >= 320 bars so each split >= 100 or skip gracefully)
  let splits: ValidationReport["splits"] = null;
  const trainEnd = Math.floor(bars.length * 0.6);
  const valStart = trainEnd + embargoBars;
  const valEnd = Math.floor(bars.length * 0.8);
  const holdStart = valEnd + embargoBars;
  if (
    trainEnd >= 100 &&
    valEnd - valStart >= 100 &&
    bars.length - holdStart >= 100
  ) {
    splits = {
      train: summarize(
        runStrategy(bars.slice(0, trainEnd), frame, costBps, strategy, opts),
      ),
      validation: summarize(
        runStrategy(
          bars.slice(valStart, valEnd),
          frame,
          costBps,
          strategy,
          opts,
        ),
      ),
      holdout: summarize(
        runStrategy(bars.slice(holdStart), frame, costBps, strategy, opts),
      ),
    };
  }

  // Rolling non-overlapping walk-forward windows (each window has >= 120 bars)
  let walkForward: ValidationReport["walkForward"] = null;
  if (bars.length >= 260) {
    const windowSize = Math.max(120, Math.floor(bars.length / 4));
    const windows: WalkForwardWindow[] = [];
    for (
      let start = 0, w = 1;
      start + windowSize <= bars.length;
      start += windowSize, w++
    ) {
      const slice = bars.slice(start, start + windowSize);
      const r = runStrategy(slice, frame, costBps, strategy, opts);
      windows.push({
        window: w,
        from: r.from,
        to: r.to,
        bars: r.count,
        trades: r.trades.length,
        net: r.net,
        drawdown: r.drawdown,
        profitable: new D(r.net).gt(0),
      });
    }
    if (windows.length >= 2) {
      const total = windows.reduce((s, w) => s.add(w.net), new D(0));
      const profCount = windows.filter((w) => w.profitable).length;
      const sorted = windows.map((w) => new D(w.net)).sort((a, b) => a.cmp(b));
      const mid = sorted[Math.floor((sorted.length - 1) / 2)];
      const totalTrades = windows.reduce((s, w) => s + w.trades, 0);
      walkForward = {
        windows,
        profitableWindowPct: new D(profCount)
          .div(windows.length)
          .mul(100)
          .toFixed(1),
        totalOosNet: total.toFixed(),
        medianWindowNet: mid.toFixed(),
        verdict:
          totalTrades < 10
            ? "INSUFFICIENT_SAMPLE"
            : total.gt(0)
              ? "EXPLORATORY_POSITIVE"
              : "NEGATIVE_OOS",
      };
    }
  }

  return {
    strategy,
    frame,
    embargoBars,
    splits,
    walkForward,
    costSweep,
    breakevenCostBps,
  };
}
