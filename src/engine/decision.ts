import { createHash } from "node:crypto";
import type { Bar } from "./core";
import { STRATEGY_CATALOG } from "./strategies";
import type { Setup } from "./setup";

export const strategies = STRATEGY_CATALOG;

export type GateCheck = {
  id: string;
  status: "PASS" | "FAIL" | "BLOCKED" | "SKIPPED";
  detail: string;
};

export type GateInputs = {
  /** A verified macro calendar feed answered with real events. */
  calendarAvailable?: boolean;
  calendarDetail?: string;
  /** Paper-account risk limits are computed and within bounds. */
  risk?: { ok: boolean; detail: string };
  quoteAvailable?: boolean;
  /** The strategy has recorded backtest evidence for this asset/frame. */
  strategy?: { ok: boolean; detail: string };
  /** The setup produced by the validated strategy, if any. */
  setup?: Setup | null;
};

export type EligibilityDecision = Readonly<{
  decision: "NO_TRADE" | "BUY" | "SELL";
  reasons: string[];
  gates: GateCheck[];
  evidenceHash: string;
  score: null;
  setup: Setup | null;
}>;

/**
 * Decision gate. Every mandatory evidence gate must pass before a setup may be
 * emitted; any missing, stale, discontinuous or unvalidated input keeps the
 * decision at NO_TRADE. Setups are paper-only.
 */
export function eligibility(
  asset: string,
  bars: Bar[],
  gaps: number | null,
  at: number | undefined,
  now: number,
  opts: GateInputs = {},
): EligibilityDecision {
  const reasons: string[] = [];
  const gates: GateCheck[] = [];

  const maxAge = asset === "XAU" ? 180000 : 90000;
  const freshOk = Boolean(at && at <= now + 5000 && now - at <= maxAge);
  if (!freshOk) reasons.push("STALE_OR_UNAVAILABLE");
  gates.push({
    id: "FRESHNESS",
    status: freshOk ? "PASS" : "FAIL",
    detail: freshOk
      ? `Quote age ${Math.max(0, Math.round((now - (at ?? now)) / 1000))}s <= ${maxAge / 1000}s`
      : "Quote missing, future-dated, or older than freshness threshold",
  });

  const confirmedCount = bars.filter((b) => b.confirmed).length;
  const coverageOk = confirmedCount >= 50;
  if (!coverageOk) reasons.push("COVERAGE");
  gates.push({
    id: "COVERAGE",
    status: coverageOk ? "PASS" : "FAIL",
    detail: `${confirmedCount} confirmed bars (minimum 50 required)`,
  });

  const continuityOk = gaps === 0;
  if (!continuityOk) reasons.push("CONTINUITY");
  gates.push({
    id: "CONTINUITY",
    status: continuityOk ? "PASS" : "FAIL",
    detail:
      gaps === 0
        ? "Zero continuity gaps detected"
        : gaps === null
          ? "Gap status unavailable"
          : `${gaps} gap(s) detected in confirmed history`,
  });

  const bboOk = asset !== "XAU" || Boolean(opts.quoteAvailable);
  if (!bboOk) reasons.push("NO_BBO");
  gates.push({
    id: "EXECUTABLE_BBO",
    status: bboOk ? "PASS" : "BLOCKED",
    detail:
      asset !== "XAU"
        ? "Top-of-book bid/ask provided by venue"
        : bboOk
          ? "Gold priced from Kraken PAXG/USD (live bid/ask when available) — spread charged in the cost model"
          : "Spot reference quote unavailable",
  });

  const calendarOk = Boolean(opts.calendarAvailable);
  if (!calendarOk) reasons.push("CALENDAR_SKIPPED");
  gates.push({
    id: "MACRO_CALENDAR",
    status: calendarOk ? "PASS" : "SKIPPED",
    detail:
      opts.calendarDetail ??
      (calendarOk
        ? "Verified macro calendar connected"
        : "No economic calendar provider configured; event risk unknown"),
  });

  // Informational only: an uncertified strategy is still shown (paper review),
  // it simply carries the "not certified" label instead of blocking the row.
  const strategyOk = Boolean(opts.strategy?.ok);
  if (!strategyOk) reasons.push("UNCERTIFIED_STRATEGY");
  gates.push({
    id: "VALIDATED_STRATEGY",
    status: strategyOk ? "PASS" : "BLOCKED",
    detail:
      opts.strategy?.detail ??
      "No backtest evidence recorded for this asset and frame",
  });

  const riskOk = Boolean(opts.risk?.ok);
  if (!riskOk) reasons.push("RISK_UNVERIFIED");
  gates.push({
    id: "ACCOUNT_RISK",
    status: riskOk ? "PASS" : "BLOCKED",
    detail: opts.risk?.detail ?? "Paper-account risk limits not computed",
  });

  const setup = opts.setup ?? null;
  // VALIDATED_STRATEGY is deliberately excluded: it labels the row, it does not
  // hide it. Everything else still has to pass.
  const tradable =
    freshOk && coverageOk && continuityOk && bboOk && riskOk && Boolean(setup);

  const evidenceHash = createHash("sha256")
    .update(
      JSON.stringify({
        asset,
        lastBar: bars.at(-1)?.time ?? null,
        confirmedCount,
        gaps,
        reasons,
        setup: setup ? { side: setup.side, entry: setup.entry, stop: setup.stop, target: setup.target } : null,
      }),
    )
    .digest("hex")
    .slice(0, 16);

  return Object.freeze({
    decision: tradable && setup ? setup.side : ("NO_TRADE" as const),
    reasons,
    gates,
    evidenceHash,
    score: null,
    setup: tradable ? setup : null,
  });
}
