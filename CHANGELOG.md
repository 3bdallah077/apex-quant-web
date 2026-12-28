# Changelog

## 0.2.0
- Added append-only `candle_revisions`, `feed_gaps`, `executed_trades`, `trade_watermarks`, `signal_journal`, `chart_drawings`, `alert_rules`, `alert_events`, and `calendar_events` tables plus Drizzle migration `0001_durable_revisions_and_platform.sql`.
- Implemented `src/engine/persistence.ts` with canonical SHA-256 candle hashing, rollback rejection, disconnect replay drill, gap detection/resolution, and monotonic trade reconciliation.
- Added 3 research strategies alongside `EMA20x50-v1` (`DONCHIAN20x10-v1`, `RSI_MEANREV14-v1`, `MACD_TREND-v1`), conservative intra-bar ATR stop-loss/take-profit, and full performance metrics + equity curve.
- Added `src/engine/validation.ts` (embargoed Train/Val/Holdout splits, rolling Walk-Forward OOS, cost sensitivity sweep, breakeven bps).
- Added `src/engine/sessions.ts` (DST-aware global sessions & FX weekend detection) and `src/engine/risk.ts` (portfolio heat, daily loss cap, drawdown circuit breaker).
- Upgraded `src/engine/decision.ts` with structured per-gate checklists and deterministic `evidenceHash` while keeping the gate strictly fail-closed (`NO_TRADE`).
- Added API routes: `/api/diagnostics`, `/api/revisions`, `/api/drawings`, `/api/alerts`, `/api/calendar`, `/api/journal`.
- Fixed `/api/paper` content-type matching, switched Depth parsing to `lossless-json`, and made DB unavailability return clean HTTP 503 instead of crashing.
- Generated missing `public/icon192.png` and `public/icon512.png`, updated service worker cache, and added IndexedDB offline snapshot storage.
- Upgraded UI panels (Strategy Center, Risk tabs, Backtest metrics & equity SVG, Signals gate checklist, Sessions Calendar, Alerts CRUD, Chart Bollinger Bands & persistent drawings, Diagnostics & candle sync).
- Expanded automated tests from 15 to 26 passing Node tests (`tests/engine.test.ts` + `tests/engine-v2.test.ts`).

## 0.1.0
First private research preview. Dashboard, charts, public provider adapters, Kraken depth validation, conservative no-trade decision, sizing, chronological strategy test, manual isolated paper journal, mobile PWA assets.
