# Validation Report v0.2.0 (with Live Supabase PostgreSQL 17.12)

## Automated Unit & Engine Tests
- `npx tsx --test tests/*.test.ts`: **26 / 26 passing** (`tests/engine.test.ts` + `tests/engine-v2.test.ts`)
- `npm run typecheck`: **0 errors**
- `npm run lint`: **0 errors**
- `npm run build`: **success** (Next.js 16.4.6 Turbopack, 12 dynamic API routes + SSR home)

## Live Supabase PostgreSQL 17.12 Integration Tests (`tests/db-integration.ts`)
- Executed via Supavisor Transaction Pooler (`:6543`) on PostgreSQL `17.12`: **ALL PASSED**
  - `candle_revisions`: 60 confirmed inserted (1 unconfirmed ignored), 60 idempotent unchanged, 1 correction (`rev#2` preserving `rev#1`), revert-to-prior-hash rejected (`rollbacksRejected: 1`), stale-timestamp rollback rejected (`rollbacksRejected: 1`)
  - `feed_gaps`: 1 gap detected on missing bar, 1 gap resolved on backfill
  - `executed_trades` + `trade_watermarks`: duplicate skipped across reconnect (`duplicatesSkipped: 1`), stale trade timestamp rejected (`rollbacksRejected: 1`), exact decimal cumulative delta `0.15 → 0.5`, `tradeCount: 3`, `reconnectCount: 1`

## Live HTTP End-to-End Verification (`http://127.0.0.1:3000` + Live Supabase + Live Kraken/Gold)
- `GET /api/health`: `{"ok":true,"database":"CONNECTED","version":"0.2.0","databaseConfigured":true,"decisionGate":"NO_TRADE"}`
- `POST /api/revisions` (BTC 60m real Kraken sync, twice): `unchanged: 720, ignoredUnconfirmed: 1` (fully idempotent)
- `POST/GET/DELETE /api/alerts`: full cookie-isolated CRUD round-trip verified in Supabase `alert_rules`
- `POST/GET/DELETE /api/drawings`: full cookie-isolated CRUD round-trip verified in Supabase `chart_drawings`
- `POST /api/paper` (real live Kraken BTC/USD Depth BUY → SELL):
  - BUY `0.001 BTC @ 49878.30000`, fee `0.1995132`, cash `9949.9221868` — HTTP 200
  - SELL `0.001 BTC @ 49878.20000`, fee `0.1995128`, cash `9999.600874`, exact PnL `-0.399126` — HTTP 200
- `POST /api/backtests` (`EMA20x50-v1`, BTC 1H, 10 bps): saved to Supabase `research_runs` (720 live bars, 6 trades, net `-4471.8497`)
- `GET /api/diagnostics`: live row counts confirmed (`candleRevisions: 1460`, `feedGaps: 3` real XAU weekend gaps, `researchRuns: 1`, `paperLedger: 2`, `decisionGate: NO_TRADE`)

## Not Claimed / Requires External Setup
- Final public Vercel production deploy (Vercel project `apex-quant-pro` created and `DATABASE_URL` encrypted; deploy source via Vercel CLI or connected Git repo so binary PNGs upload cleanly).
- Licensed macro calendar provider, Twelve Data API key, broker execution terms, user auth, background workers, push notifications, and physical Android testing / APK.
