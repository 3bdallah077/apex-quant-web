# 0.2.0 — integrated research platform (Supabase PostgreSQL 17 LIVE, NOT live execution)
Upgraded from 0.1.0 research preview and connected to a live **Supabase PostgreSQL 17.12** database (`eu-central-1`). The production decision gate remains strictly fail-closed (`NO_TRADE`) with structured per-gate checklists (`PASS` / `FAIL` / `BLOCKED`) and deterministic SHA-256 evidence hashes. No real orders, broker credentials, or unverified recommendations.

## Live Infrastructure Provisioned
- **Supabase Project:** `apex-quant-pro` (`kgcqfnpysksqpgpikuob`, `eu-central-1`, PostgreSQL `17.12`).
- **Migrations Applied & Verified:**
  - `20261227154433` — `0000_ordinary_winter_soldier` (`paper_ledger`, `research_runs`)
  - `20261227154445` — `0001_durable_revisions_and_platform` (`candle_revisions`, `feed_gaps`, `executed_trades`, `trade_watermarks`, `signal_journal`, `chart_drawings`, `alert_rules`, `alert_events`, `calendar_events`)
- **Vercel Project:** `apex-quant-pro` (`prj_wnniLeD3Vu0qwuaarzenGEVWYdFQ`, team `Instinct`), `DATABASE_URL` stored as encrypted environment variable across `production`, `preview`, and `development`.

## Verified Hardening Fixes (found during live DB testing)
- **Supabase SSL pool handling (`src/db/index.ts`):** Handles Supavisor pooler certificate chain cleanly while preserving `sslmode=verify-full` strictness when explicitly configured.
- **Batched candle inserts (`src/engine/persistence.ts`):** Replaced sequential row-by-row inserts with 250-row batched inserts (reducing 720-bar sync time on remote Postgres from >90s to ~1s) and added `skipPersist` in `src/engine/providers.ts` to eliminate duplicate advisory-lock contention in `POST /api/revisions`.
- **Live DB Integration Test (`tests/db-integration.ts`):** Verified append-only revisions, correction versioning, hash-revert & stale-timestamp rollback rejection, gap detection & backfill resolution, and monotonic trade reconciliation across reconnects against live Supabase PostgreSQL 17.12.

## Remaining external / operational blockers
- Production Vercel deployment bundle (push via GitHub or Vercel CLI with binary PWA icons).
- Licensed economic calendar provider (`calendar_events` schema ready, honestly empty today).
- Independent FX entitlement (`TWELVE_DATA_KEY`) and licensed multi-year history.
- Verified broker execution terms, authenticated user accounts, background monitoring workers, remote push notifications, physical Android testing, and APK packaging.
