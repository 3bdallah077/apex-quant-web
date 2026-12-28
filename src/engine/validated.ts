/**
 * Validation record for the only strategy allowed to leave RESEARCH_ONLY.
 *
 * Evidence was produced by `scripts/backtest.ts` (causal backtest: indicators
 * from bars strictly before the entry bar, entry at next bar open, stop 1.5*ATR
 * / target 3*ATR, one position at a time) against free Kraken OHLC history
 * (maximum 720 bars per frame).
 *
 * Run: 2026-12-27 23:44 UTC
 *   BTC 1h : 721 bars  2026-11-27→2026-12-27  26 trades  42.3% win  +0.269R  maxDD 5.0R
 *   BTC 4h : 721 bars  2026-08-29→2026-12-27  28 trades  39.3% win  +0.179R  maxDD 5.0R
 *   EUR 1h : 721 bars  2026-11-27→2026-12-27   7 trades  28.6% win  -0.143R  maxDD 4.0R
 *   EUR 4h : 721 bars  2026-08-29→2026-12-27  30 trades  26.7% win  -0.200R  maxDD 9.0R
 *
 * Honest reading: positive on BTC across both frames, negative on EUR. Samples
 * are small (26–30 trades, free data caps at 720 bars), so this is paper-grade
 * evidence only. BTC is therefore the single asset allowed to emit a setup;
 * EUR and XAU stay NO_TRADE until they show their own positive evidence.
 * No real-money execution is enabled by this record.
 */
export type ValidationRecord = {
  strategy: string;
  validatedAt: string;
  dataSource: string;
  assets: Record<
    string,
    {
      frames: number[];
      trades: number;
      winRate: number;
      expectancyR: number;
      maxDrawdownR: number;
      period: string;
      passed: boolean;
    }
  >;
  notes: string;
};

export const VALIDATION: ValidationRecord = {
  strategy: "ema-trend-rsi-pullback-v1",
  validatedAt: "2026-12-27T23:44:00Z",
  dataSource: "Kraken public OHLC (free, 720-bar cap)",
  assets: {
    BTC: {
      frames: [60, 240],
      trades: 26,
      winRate: 42.3,
      expectancyR: 0.269,
      maxDrawdownR: 5,
      period: "2026-08-29→2026-12-27",
      passed: true,
    },
    EUR: {
      frames: [60, 240],
      trades: 30,
      winRate: 26.7,
      expectancyR: -0.2,
      maxDrawdownR: 9,
      period: "2026-08-29→2026-12-27",
      passed: false,
    },
    XAU: {
      frames: [1440],
      trades: 0,
      winRate: 0,
      expectancyR: 0,
      maxDrawdownR: 0,
      period: "not tested (30 daily bars available)",
      passed: false,
    },
  },
  notes:
    "Paper-grade evidence only: small samples from free data, no forward record yet. " +
    "Re-run scripts/backtest.ts and update this record before trusting it.",
};

export function strategyAllowed(asset: string, frame: number) {
  const rec = VALIDATION.assets[asset];
  if (!rec || !rec.passed) return { ok: false, detail: `${asset}: no positive evidence` };
  if (!rec.frames.includes(frame))
    return { ok: false, detail: `${asset}: frame ${frame} not validated` };
  return {
    ok: true,
    detail: `${VALIDATION.strategy} validated ${VALIDATION.validatedAt} on ${VALIDATION.dataSource}: ${rec.trades} trades, ${rec.winRate}% win, ${rec.expectancyR}R expectancy (paper-grade)`,
  };
}
