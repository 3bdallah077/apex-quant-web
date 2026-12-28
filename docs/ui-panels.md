# APEX QUANT — the interface, panel by panel

Written 2026-12-28 so anyone picking this up knows what already exists before
building something new. Every panel below is in `src/app/drawer.tsx` unless a
different file is named.

## Main navigation (top bar, `src/app/dashboard.tsx`)

| Button | Panel key | What it shows |
| --- | --- | --- |
| الرئيسية / Home | `""` | Market overview: BTC, XAU, EUR quotes, the chart, the analysis summary (RSI, trend, regime, ATR%, data source), the timeframe table, the latest engine setups, the BTC liquidity panel, and the macro-calendar warning. |
| الأسواق / Markets | `markets` | Every tracked market with its frame, quote, spread and freshness. |
| الرسم البياني / Chart | `chart` | The full-size chart. |
| الإشارات / Signals | `signals` | **The engine's paper recommendations.** Top block: the live scope (which strategies may emit, with their numbers and the train/test split, plus how many are stopped as RESEARCH_ONLY). Below it: paper-vs-backtest drift, then one card per journal row with entry, stop, target, net R after cost, gross R, trades, OOS, profit factor, max drawdown, R:R, source and period, management, cost/risk, execution, the certification verdict with every criterion marked, and the list of blocking gates. |
| المزيد / More | `more` | The tools menu below. |

## Tools menu (panel keys `0` … `9`)

| Key | Panel | What it does |
| --- | --- | --- |
| `0` | مركز الاستراتيجيات / Strategy center | One card per strategy in the catalog: id, status, name, description, and a button that jumps to Backtesting with that strategy preselected. |
| `1` | إدارة المخاطر / Risk manager | The risk panel (`Risk`). |
| `2` | الاختبار التاريخي / Backtesting | `Research`: runs a backtest through `/api/backtests` (or a local CSV), with strategy, asset, frame, cost, stop/target ATR multiples, and renders the full report. |
| `3` | أداء الاختبارات / Research performance | The same `Research` component in history mode: the saved runs from `/api/backtests`. |
| `4` | التداول الورقي / Paper trading | Manual paper simulation on Kraken BTC/USD through `/api/paper`: one unleveraged long at a time, 0.4% assumed fee per side, no automatic exits. Shows virtual cash, a buy or close form (quantity is locked to the open position when closing), a rejection message with the API reason, a CSV export, and the fill history with fee and P&L. |
| `5` | التقويم الاقتصادي / Economic calendar | `/api/calendar`: provider status, global sessions (London/NY overlap, FX weekend) with local times. |
| `6` | التنبيهات / Notifications | Alert rules from `/api/alerts`: create a rule (asset, metric, threshold) and delete one. |
| `7` | الإعدادات / Settings | Settings panel (theme, language, and the rest of the app preferences). |
| `8` | تشخيص البيانات / Diagnostics | Data health: database, tables, open data gaps per market and frame. |
| `9` | التثبيت والتنزيل / Install & download | Android install instructions and the source download (zip + SHA256). |

## Overlays

- `details` — Analysis details: the full indicator read-out for the selected market and frame, including the bar table and the evidence hash.
- `signals` — the Signals panel above, also reachable from the decision button on the home screen.

## Panels that read the strategy measurements

Three places show strategy numbers, and all three read the same source
(`src/engine/stats.json`) so they can never disagree:

1. Signals → live scope (`/api/live-scope`): the strategies the engine may emit.
2. Signals → journal cards (`/api/journal`): every journal row, enriched with the
   current measurement and the certification verdict.
3. Signals → paper vs backtest (`/api/paper-summary`): live paper results next to
   the backtest for the same strategy, asset and frame.
