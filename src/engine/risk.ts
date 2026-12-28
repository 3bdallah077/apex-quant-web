import { D, price } from "./core";

export type OpenExposure = {
  asset: string;
  riskAmountUsd: string;
  side: "LONG" | "SHORT";
};

export type PortfolioRiskResult = {
  status: "WITHIN_LIMITS" | "WARNING" | "BREACH";
  equity: string;
  totalOpenRiskUsd: string;
  totalOpenRiskPct: string;
  maxPortfolioRiskPct: string;
  remainingRiskBudgetUsd: string;
  dailyLossPct: string;
  maxDailyLossPct: string;
  drawdownPct: string;
  maxDrawdownPct: string;
  reasons: string[];
};

const nonNegDecimal = (v: string) => {
  if (v === "0" || v === "0.0" || v === "0.00") return new D(0);
  return new D(price.parse(v));
};

/**
 * Exact decimal portfolio-level risk & heat check.
 * Enforces hard caps on total open risk, daily loss, and peak-to-trough drawdown.
 */
export function portfolioRisk(input: {
  equity: string;
  peakEquity: string;
  dailyPnl: string; // may be negative
  maxPortfolioRiskPct: string;
  maxDailyLossPct: string;
  maxDrawdownPct: string;
  openPositions: OpenExposure[];
}): PortfolioRiskResult {
  const equity = new D(price.parse(input.equity));
  const peak = D.max(equity, new D(price.parse(input.peakEquity)));
  const dailyPnl = new D(input.dailyPnl);
  if (!dailyPnl.isFinite()) throw new Error("invalid dailyPnl");

  const maxPortPct = nonNegDecimal(input.maxPortfolioRiskPct);
  const maxDailyPct = nonNegDecimal(input.maxDailyLossPct);
  const maxDdPct = nonNegDecimal(input.maxDrawdownPct);

  if (maxPortPct.gt(10) || maxDailyPct.gt(10) || maxDdPct.gt(50)) {
    throw new Error("risk caps exceed safety bounds");
  }

  const totalOpenRisk = input.openPositions.reduce(
    (sum, p) => sum.add(nonNegDecimal(p.riskAmountUsd)),
    new D(0),
  );
  const openRiskPct = totalOpenRisk.div(equity).mul(100);
  const remainingBudget = equity
    .mul(maxPortPct)
    .div(100)
    .sub(totalOpenRisk);

  const dailyLossPct = dailyPnl.isNegative()
    ? dailyPnl.abs().div(equity).mul(100)
    : new D(0);
  const drawdownPct = peak.sub(equity).div(peak).mul(100);

  const reasons: string[] = [];
  let status: PortfolioRiskResult["status"] = "WITHIN_LIMITS";

  if (openRiskPct.gt(maxPortPct)) {
    reasons.push("PORTFOLIO_HEAT_BREACH");
    status = "BREACH";
  } else if (openRiskPct.gte(maxPortPct.mul("0.8")) && openRiskPct.gt(0)) {
    reasons.push("PORTFOLIO_HEAT_NEAR_CAP");
    if (status === "WITHIN_LIMITS") status = "WARNING";
  }

  if (dailyLossPct.gte(maxDailyPct)) {
    reasons.push("DAILY_LOSS_LIMIT_BREACH");
    status = "BREACH";
  } else if (dailyLossPct.gte(maxDailyPct.mul("0.75")) && dailyLossPct.gt(0)) {
    reasons.push("DAILY_LOSS_NEAR_LIMIT");
    if (status === "WITHIN_LIMITS") status = "WARNING";
  }

  if (drawdownPct.gte(maxDdPct)) {
    reasons.push("MAX_DRAWDOWN_CIRCUIT_BREAKER");
    status = "BREACH";
  } else if (drawdownPct.gte(maxDdPct.mul("0.75")) && drawdownPct.gt(0)) {
    reasons.push("DRAWDOWN_ELEVATED");
    if (status === "WITHIN_LIMITS") status = "WARNING";
  }

  const uniqueAssets = new Set(input.openPositions.map((p) => p.asset));
  if (input.openPositions.length > uniqueAssets.size) {
    reasons.push("CONCENTRATED_DUPLICATE_ASSET");
    if (status === "WITHIN_LIMITS") status = "WARNING";
  }
  if (uniqueAssets.has("EUR") && uniqueAssets.has("XAU")) {
    reasons.push("USD_MACRO_CORRELATION");
    if (status === "WITHIN_LIMITS") status = "WARNING";
  }

  return {
    status,
    equity: equity.toFixed(),
    totalOpenRiskUsd: totalOpenRisk.toFixed(),
    totalOpenRiskPct: openRiskPct.toFixed(2),
    maxPortfolioRiskPct: maxPortPct.toFixed(2),
    remainingRiskBudgetUsd: remainingBudget.toFixed(2),
    dailyLossPct: dailyLossPct.toFixed(2),
    maxDailyLossPct: maxDailyPct.toFixed(2),
    drawdownPct: drawdownPct.toFixed(2),
    maxDrawdownPct: maxDdPct.toFixed(2),
    reasons,
  };
}

/**
 * Exact pip value calculator for linear FX quotes ending in USD (e.g., EUR/USD).
 */
export function fxPipValueUsd(units: string, pipSize = "0.0001") {
  return new D(price.parse(units)).mul(price.parse(pipSize)).toFixed();
}
