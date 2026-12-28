# Research Strategy Registry (ALL `RESEARCH_ONLY`)

All strategies execute long-only at next tradable bar open with exact `Decimal.js` math, zero lookahead, and explicit per-side bps costs. None are authorized for live trading.

1. **`EMA20x50-v1`** — Enter long when EMA(20) crosses above EMA(50); exit when EMA(20) < EMA(50).
2. **`DONCHIAN20x10-v1`** — Enter long when close exceeds prior 20-bar high; exit when close breaks below prior 10-bar low.
3. **`RSI_MEANREV14-v1`** — Enter long when Wilder RSI(14) crosses up above 30; exit when RSI(14) >= 60.
4. **`MACD_TREND-v1`** — Enter long when MACD(12,26,9) histogram turns positive while close > EMA(50); exit when histogram turns negative.

Optional conservative ATR stop-loss and take-profit multipliers apply worst-case ordering (when both hit in the same bar, `STOP_LOSS` fires first; gap-through fills at worse open).
