import { test } from "node:test";
import assert from "node:assert/strict";
import { Bar } from "../src/engine/core";
import {
  MemoryRevisionStore,
  canonicalCandleHash,
  detectContinuityGaps,
  replayDisconnectScenario,
} from "../src/engine/persistence";
import { runStrategy, STRATEGY_IDS } from "../src/engine/strategies";
import { validateStrategy } from "../src/engine/validation";
import { getMarketSessions } from "../src/engine/sessions";
import { fxPipValueUsd, portfolioRisk } from "../src/engine/risk";
import { eligibility } from "../src/engine/decision";

const bars: Bar[] = Array.from({ length: 420 }, (_, i) => {
  const wave = Math.sin(i / 8) * 18 + Math.cos(i / 21) * 9;
  const px = +(200 + wave).toFixed(2);
  return {
    time: 1700002800 + i * 3600,
    open: px.toFixed(2),
    high: (px + 4).toFixed(2),
    low: (px - 4).toFixed(2),
    close: (+(px + Math.sin(i / 3) * 2).toFixed(2)).toFixed(2),
    volume: "10",
    confirmed: true,
    count: 100,
  };
});

test("candle revisions: append-only, idempotent, correction versioning, rollback rejected", () => {
  const store = new MemoryRevisionStore();
  const t0 = 1_700_000_000_000;

  // Unconfirmed bar must be ignored
  const unconf = store.persistConfirmedCandles(
    "Kraken",
    "BTC",
    60,
    [bars[0], { ...bars[1], confirmed: false }],
    { receivedAt: t0 },
  );
  assert.equal(unconf.inserted, 1);
  assert.equal(unconf.ignoredUnconfirmed, 1);

  // Re-sending identical candle is idempotent
  const idem = store.persistConfirmedCandles("Kraken", "BTC", 60, [bars[0]], {
    receivedAt: t0 + 1000,
  });
  assert.equal(idem.unchanged, 1);
  assert.equal(idem.corrections, 0);

  // Correction creates revision 2 and preserves revision 1
  const corr: Bar = { ...bars[0], close: "299.99", high: "305.00" };
  const cRes = store.persistConfirmedCandles("Kraken", "BTC", 60, [corr], {
    receivedAt: t0 + 2000,
    sourceEvent: "correction",
  });
  assert.equal(cRes.corrections, 1);
  const hist = store.getAllRevisions("Kraken", "BTC", 60, bars[0].time);
  assert.equal(hist.length, 2);
  assert.equal(hist[0].revision, 1);
  assert.equal(hist[1].revision, 2);
  assert.equal(hist[1].supersedesRevision, 1);
  assert.notEqual(hist[0].contentHash, hist[1].contentHash);

  // Reverting back to prior hash is strictly rejected
  const revert = store.persistConfirmedCandles("Kraken", "BTC", 60, [bars[0]], {
    receivedAt: t0 + 3000,
  });
  assert.equal(revert.rollbacksRejected, 1);

  // Older receipt timestamp is strictly rejected
  const stale = store.persistConfirmedCandles(
    "Kraken",
    "BTC",
    60,
    [{ ...bars[0], close: "301.00", high: "305.00" }],
    { receivedAt: t0 + 500 },
  );
  assert.equal(stale.rollbacksRejected, 1);
  assert.equal(store.getAllRevisions("Kraken", "BTC", 60, bars[0].time).length, 2);
});

test("canonical candle hash normalizes trailing zeros identically", () => {
  const a: Bar = { ...bars[0], close: "200.50", open: "200.0" };
  const b: Bar = { ...bars[0], close: "200.5", open: "200" };
  assert.equal(canonicalCandleHash(a), canonicalCandleHash(b));
});

test("disconnect replay drill: gap, correction, rollback veto, backfill & causal isolation", () => {
  const res = replayDisconnectScenario(bars, 60);
  assert.equal(res.step1.inserted, 60);
  assert.equal(res.step2.corrections, 1);
  assert.equal(res.step2.gapsDetected, 1);
  assert.equal(res.rollbackAttempt.rollbacksRejected, 1);
  assert.equal(res.backfill.gapsResolved, 1);
  assert.equal(res.revisions55Count, 2);
  assert.equal(res.openGapsAfterBackfill, 0);
  assert.equal(res.resolvedGapsAfterBackfill, 1);
  assert.notEqual(res.bar55BeforeCorrection, res.bar55AfterCorrection);
  assert.equal(res.bar55BeforeCorrection, bars[55].close);
});

test("gap detector finds exact missing bar ranges without filling them", () => {
  const withGap = [...bars.slice(0, 10), ...bars.slice(13, 20)];
  const gaps = detectContinuityGaps(withGap, 60);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].missingBars, 3);
  assert.equal(gaps[0].gapStart, bars[10].time);
  assert.equal(gaps[0].gapEnd, bars[12].time);
});

test("executed trades reconcile idempotently across reconnect and reject timestamp rollback", () => {
  const store = new MemoryRevisionStore();
  const base = 1_700_000_000_000;
  const r1 = store.reconcileExecutedTrades([
    {
      provider: "Kraken",
      asset: "BTC",
      tradeId: "1001",
      tradeTimeMs: base,
      price: "60000.0",
      qty: "0.25",
      side: "buy",
      epoch: 1,
      receivedAt: base,
    },
    {
      provider: "Kraken",
      asset: "BTC",
      tradeId: "1002",
      tradeTimeMs: base + 1000,
      price: "60001.0",
      qty: "0.10",
      side: "sell",
      epoch: 1,
      receivedAt: base + 1000,
    },
  ]);
  assert.equal(r1.inserted, 2);
  assert.equal(r1.watermark?.cumulativeDelta, "0.15");
  assert.equal(r1.watermark?.lastTradeId, "1002");

  // Reconnect replays trade 1002 (dup), sends stale 999 (rejected), and new 1003
  const r2 = store.reconcileExecutedTrades(
    [
      {
        provider: "Kraken",
        asset: "BTC",
        tradeId: "999",
        tradeTimeMs: base - 5000,
        price: "59999.0",
        qty: "5.0",
        side: "buy",
        epoch: 2,
        receivedAt: base + 5000,
      },
      {
        provider: "Kraken",
        asset: "BTC",
        tradeId: "1002",
        tradeTimeMs: base + 1000,
        price: "60001.0",
        qty: "0.10",
        side: "sell",
        epoch: 2,
        receivedAt: base + 5000,
      },
      {
        provider: "Kraken",
        asset: "BTC",
        tradeId: "1003",
        tradeTimeMs: base + 2000,
        price: "60005.0",
        qty: "0.35",
        side: "buy",
        epoch: 2,
        receivedAt: base + 5000,
      },
    ],
    { isReconnect: true },
  );
  assert.equal(r2.inserted, 1);
  assert.equal(r2.duplicatesSkipped, 1);
  assert.equal(r2.rollbacksRejected, 1);
  assert.equal(r2.watermark?.cumulativeDelta, "0.5");
  assert.equal(r2.watermark?.tradeCount, 3);
  assert.equal(r2.watermark?.reconnectCount, 1);
});

test("all 4 research strategies are deterministic, chronological, and cost-monotone", () => {
  for (const id of STRATEGY_IDS) {
    const low = runStrategy(bars, 60, 1, id);
    const high = runStrategy(bars, 60, 40, id);
    assert.deepEqual(low, runStrategy(bars, 60, 1, id));
    assert.equal(low.status, "INSUFFICIENT_VALIDATION");
    assert.ok(low.metrics.equityCurve.length >= 1);
    if (low.trades.length > 0) {
      assert.ok(+low.net > +high.net, `${id} net must decrease with higher cost`);
      for (const t of low.trades) {
        assert.ok(t.entered < t.exited, `${id} chronological fill`);
        assert.ok(t.barsHeld >= 1);
      }
    }
  }
});

test("worst-case intra-bar rule: STOP_LOSS fires before TAKE_PROFIT when both hit", () => {
  // First find the exact entry bar with normal ATR, then inject a bar hitting BOTH SL and TP
  const baseline = runStrategy(bars, 60, 5, "EMA20x50-v1", {
    stopAtrMult: 1,
    targetAtrMult: 1,
  });
  assert.ok(baseline.trades.length > 0);
  const firstEntryTime = baseline.trades[0].entered;
  const entryIdx = bars.findIndex((b) => b.time === firstEntryTime);
  const spiked = bars.map((b, i) =>
    i === entryIdx + 1 ? { ...b, low: "1.00", high: "999.00" } : b,
  );
  const res = runStrategy(spiked, 60, 5, "EMA20x50-v1", {
    stopAtrMult: 1,
    targetAtrMult: 1,
  });
  assert.equal(res.trades[0].exitReason, "STOP_LOSS");
  assert.equal(res.trades[0].exited, spiked[entryIdx + 1].time);
});

test("walk-forward validation produces embargoed splits and cost sweep", () => {
  const longBars: Bar[] = Array.from({ length: 600 }, (_, i) => {
    const wave = Math.sin(i / 8) * 18 + Math.cos(i / 21) * 9;
    const px = +(200 + wave).toFixed(2);
    return {
      time: 1700002800 + i * 3600,
      open: px.toFixed(2),
      high: (px + 4).toFixed(2),
      low: (px - 4).toFixed(2),
      close: (+(px + Math.sin(i / 3) * 2).toFixed(2)).toFixed(2),
      volume: "10",
      confirmed: true,
      count: 100,
    };
  });
  const v = validateStrategy(longBars, 60, 10, "EMA20x50-v1", {
    embargoBars: 5,
  });
  assert.ok(v.splits !== null);
  assert.ok(v.splits!.train.to < v.splits!.validation.from);
  assert.ok(v.splits!.validation.to < v.splits!.holdout.from);
  assert.ok(v.walkForward !== null);
  assert.ok(v.walkForward!.windows.length >= 2);
  assert.ok(v.costSweep.length >= 3);
});

test("global market sessions detect FX weekend and London/NY overlap correctly", () => {
  // Saturday 2026-12-26 12:00 UTC -> FX closed
  const sat = getMarketSessions(Date.parse("2026-12-26T12:00:00Z"));
  assert.equal(sat.fxWeekendClosed, true);
  assert.equal(sat.overlapLondonNy, false);
  assert.equal(sat.holidayCalendarStatus, "UNKNOWN_HOLIDAY_CALENDAR");
  assert.ok(sat.sessions.every((s) => !s.open));

  // Wednesday 2026-12-23 14:30 UTC -> London (14:30) and NY (09:30) both open
  const wed = getMarketSessions(Date.parse("2026-12-23T14:30:00Z"));
  assert.equal(wed.fxWeekendClosed, false);
  assert.equal(wed.overlapLondonNy, true);
});

test("portfolio risk engine enforces heat, daily loss, drawdown, and correlation warnings", () => {
  const ok = portfolioRisk({
    equity: "10000",
    peakEquity: "10000",
    dailyPnl: "50",
    maxPortfolioRiskPct: "4",
    maxDailyLossPct: "3",
    maxDrawdownPct: "10",
    openPositions: [{ asset: "BTC", riskAmountUsd: "100", side: "LONG" }],
  });
  assert.equal(ok.status, "WITHIN_LIMITS");
  assert.equal(ok.totalOpenRiskPct, "1.00");

  const breach = portfolioRisk({
    equity: "10000",
    peakEquity: "12000",
    dailyPnl: "-400",
    maxPortfolioRiskPct: "4",
    maxDailyLossPct: "3",
    maxDrawdownPct: "10",
    openPositions: [
      { asset: "EUR", riskAmountUsd: "250", side: "LONG" },
      { asset: "XAU", riskAmountUsd: "250", side: "LONG" },
    ],
  });
  assert.equal(breach.status, "BREACH");
  assert.ok(breach.reasons.includes("PORTFOLIO_HEAT_BREACH"));
  assert.ok(breach.reasons.includes("DAILY_LOSS_LIMIT_BREACH"));
  assert.ok(breach.reasons.includes("MAX_DRAWDOWN_CIRCUIT_BREAKER"));
  assert.ok(breach.reasons.includes("USD_MACRO_CORRELATION"));

  assert.equal(fxPipValueUsd("100000"), "10");
});

test("decision gate returns structured checklist, deterministic hash, and stays NO_TRADE", () => {
  const d1 = eligibility("BTC", bars, 0, 1000, 1001);
  const d2 = eligibility("BTC", bars, 0, 1000, 1001);
  assert.equal(d1.decision, "NO_TRADE");
  assert.equal(d1.score, null);
  assert.equal(d1.evidenceHash, d2.evidenceHash);
  assert.equal(d1.gates.find((g) => g.id === "FRESHNESS")?.status, "PASS");
  assert.equal(d1.gates.find((g) => g.id === "COVERAGE")?.status, "PASS");
  assert.equal(d1.gates.find((g) => g.id === "CONTINUITY")?.status, "PASS");
  assert.equal(
    d1.gates.find((g) => g.id === "MACRO_CALENDAR")?.status,
    "BLOCKED",
  );
  assert.equal(
    d1.gates.find((g) => g.id === "VALIDATED_STRATEGY")?.status,
    "BLOCKED",
  );
});
