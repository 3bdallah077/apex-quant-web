# Strategy specification for cross-checking (TURTLE55-v1 and DONCHIAN20x10-VOLREGIME-v1)

Written 2026-12-28 to be copied verbatim into another engine. It states exactly what
the V3 implementation does, including the places where a correct-looking
implementation can still differ. Nothing here is calibrated to another engine's
numbers.

The numbers reported by V3 came from `scripts/remeasure_handoff.py`
(`turtle_signals` / `donchian_signals` + `simulate`), not from the class-based path
in `src/apex_quant/strategies/handoff.py`. Both implement the same rules, but they
differ in warm-up, and that difference is listed in section 10.

Bars are OHLC with `time` in unix seconds, ascending, no duplicates. All prices are
the instrument's own quote currency. Indicators are computed on the close series
unless stated otherwise. Indexing below is 0-based: bar `i` is the decision bar,
bar `i-1` is the bar before it.

---

## 1. True Range

For bar `i`, with `H` = high, `L` = low, `C` = close:

```
TR(i) = max(H(i), C(i-1)) - min(L(i), C(i-1))
```

It uses the **previous close**, not the same bar's close. This is algebraically
equal to `max(H-L, |H-C(i-1)|, |L-C(i-1)|)`.

TR is undefined for `i = 0`; the TR series therefore starts at `i = 1`.

## 2. ATR

**Wilder**, not a simple moving average.

- Seeding: `ATR(n) = mean(TR(1..n))` — the simple mean of the first `n` true ranges.
- Recursion for `i > n`: `ATR(i) = (ATR(i-1) * (n-1) + TR(i)) / n`, which is the same
  as `ATR(i-1) + (TR(i) - ATR(i-1)) / n`.
- **First valid value is at index `n`**, not `n-1`, because TR starts at index 1.
- Periods used: **TURTLE55** stop = ATR(20); TURTLE55 gold gate = ATR(14);
  TURTLE55 crypto volatility gate = ATR(14). **DONCHIAN-VOLREGIME** stop = ATR(14);
  its volatility band = ATR(14).

## 3. Stop

- TURTLE55: `stop = close(i) - 2.0 * ATR20(i)` for a long; `+` for a short.
- DONCHIAN-VOLREGIME: `stop = close(i) - 2.0 * ATR14(i)` for a long; `+` for a short.

The stop is computed from the **close of the signal bar**, not from the entry price.
If the next open gaps away from the close, the realised risk is not 2 x ATR - the
stop stays where the close put it. This matters for the R denominator (section 6).

## 4. Entry

- The decision is taken on the **close of bar `i`**.
- The fill is at the **open of bar `i+1`**: `entry = open(i+1)`.
- No slippage beyond the cost model; no limit orders, no partial fills.

## 5. Exits, in order

Checked bar by bar starting at the **entry bar itself** (`cursor = i+1`), not the bar
after it:

1. **Stop**: for a long, `low(cursor) <= stop`; for a short, `high(cursor) >= stop`.
   Exit price = `stop`.
2. **Target**: for a long, `high(cursor) >= target`; for a short, `low(cursor) <= target`.
   Exit price = `target`.
3. **Time stop** (optional, off by default): if `max_bars_in_trade` is set and
   `cursor - i >= max_bars_in_trade`, exit at `close(cursor)`.

**If a bar touches both the stop and the target, the stop wins.** There is no
intrabar path reconstruction; the pessimistic branch is taken deliberately.

The target is a fixed 2R: `target = close(i) + 2 * risk` for a long, where
`risk = 2 * ATR`, so the target sits at `close + 4 * ATR` for TURTLE55 and
DONCHIAN-VOLREGIME. (Two optional exit shapes exist for the sensitivity grid - exit
on the opposite 10-bar channel, and a 1.5-ATR trail after +1R - but **neither was
used** for the reported numbers.)

## 6. The R denominator, and where cost goes

```
risk_per_unit = |entry - stop|              # entry = open(i+1), stop from section 3
gross_R       = (exit_price - entry) * sign / risk_per_unit
cost_R        = entry * bps / 10_000 / risk_per_unit
net_R         = gross_R - cost_R
```

- R is measured against the **distance from entry to stop**, in price.
- The cost is a **price distance converted into R**, not a percentage of R and not a
  deduction from the price series. It is charged on every trade, once, as a round
  trip: `entry * bps / 10_000`.
- bps used: XAU 2.5, BTC 8, ETH 8.
- `sign = +1` for a long, `-1` for a short.

## 7. When a signal becomes valid

**TURTLE55** (signal-function path used for the reported numbers):
- `rolling_max(high, N)` and `rolling_min(low, N)` are defined from index `N`
  onward, where `N = 55` by default.
- `ATR(20)` is defined from index 20 onward.
- So the first possible signal is at `index = max(55, 20) = 55`.
- On BTC and ETH the volatility gate needs at least 100 valid ATR% observations in
  the trailing 250-bar window, which pushes the first possible signal later (about
  index 100).

**DONCHIAN20x10-VOLREGIME**:
- `rolling_max/min` with `N = 20` from index 20.
- `EMA(200)` is seeded with the simple mean of the first 200 closes, so it is first
  defined at index 199; the slope test needs `EMA(i-20)`, so the first possible
  signal is at `index = 219`.
- The volatility band needs 100 valid ATR% observations in the trailing 250 bars,
  which in practice delays the first signal to about index 250.

**Class-based path** (`src/apex_quant/strategies/handoff.py`) requires
`index >= max(entry_len, atr_len, 250) + 1` for TURTLE55 and
`index >= max(entry_len, ema_len + 21, 250) + 1` for DONCHIAN. That is stricter than
the signal-function path by roughly 196 bars on TURTLE55 for gold, which is one
place two runs of "the same" strategy can legitimately differ in trade count.

## 8. The DONCHIAN volatility filter, literally

All of these must hold, on the same bar, in addition to the breakout:

1. **Trend**: for a long, `close > EMA200(i)` **and** `EMA200(i) > EMA200(i-20)`.
   Mirrored for a short. (EMA: standard exponential, multiplier `2/(200+1)`, seeded
   with the simple mean of the first 200 closes.)
2. **Volatility band**: let `ratio(j) = ATR14(j) / close(j)`. Build the list of valid
   `ratio` values over the trailing **250 bars including the current bar**. If fewer
   than 100 valid values, the bar is skipped. Sort them; take
   `lo = sorted[floor(0.10 * n)]` and `hi = sorted[floor(0.75 * n)]`. Require
   `lo <= ratio(i) <= hi`.
3. **Close location (CLV)**: with `span = high(i) - low(i)`,
   `clv = (close - low) / span` for a long, `(high - close) / span` for a short.
   Require `clv >= 0.65`. A zero span skips the bar.
4. **Anti-chase**: for a long, `close - channel_high <= ATR14(i)`; for a short,
   `channel_low - close <= ATR14(i)`.

**TURTLE55's per-asset gates** (these were fitted on other data and are part of the
ported definition):
- **BTC**: CLV of the breakout bar `>= 0.65` (same formula as above).
- **BTC and ETH**: skip the bar if the ATR(14)% rank is above 0.85. The rank is the
  fraction of valid `ATR14/close` values in the trailing **250 bars excluding the
  current bar** that are strictly below the current ratio; fewer than 100 values
  means the gate cannot be evaluated and the bar is allowed through.
- **XAU**: require the breakout to clear the channel by at least `0.25 * ATR14`:
  `(close - channel_high) / ATR14 >= 0.25` for a long, mirrored for a short.

**Breakout definition** (both strategies): the channel is the maximum high and the
minimum low of the **previous N bars, excluding the current bar**
(`max(high[i-N .. i-1])`). The trigger is a strict comparison on the current close:
`close(i) > channel_high` for a long, `close(i) < channel_low` for a short. Equality
is not a signal.

## 9. Overlap between strategies and between trades

- Each strategy is measured **independently**. There is no shared position, no
  shared capital, and no cross-strategy blocking in the per-strategy numbers.
- Within one strategy there is **at most one open position at a time**. While a trade
  is open, no new signal from that strategy is taken, even if one fires.
- After an exit at bar `k`, the **same bar `k` may produce the next decision**, and
  that decision fills at `open(k+1)`. The replay does not wait for the following bar.
  This is one of the two places that most often explain a trade-count difference: an
  engine that resumes scanning at `k+1` produces fewer trades.
- The other is section 5: checking the entry bar itself for stop and target. An
  engine that starts at the bar after entry produces slightly different exits.

## 10. Where two faithful implementations can still diverge

1. Warm-up (section 7): the class path starts ~196 bars later than the signal path.
2. Entry-bar exit check (section 5): included here, often excluded elsewhere.
3. Post-exit resumption (section 9): the exit bar itself can carry the next signal.
4. ATR first-valid index (section 2): `n`, not `n-1`.
5. Channel excluding the current bar (section 8), and strict inequality on the close.
6. Stop anchored to the signal bar's close while entry is the next open (sections 3-4).
7. Volatility band including the current bar (section 8.2) versus excluding it.
8. TURTLE's rank excluding the current bar (section 8, BTC/ETH gate) versus the band
   including it - the two windows are deliberately different.
9. Percentile selection by index `floor(0.10*n)` / `floor(0.75*n)` on the sorted list,
   which is not the same as linear interpolation.
10. Cost charged in R using the entry price (section 6), not a fixed R fraction.

## 11. What the reported numbers were

Instrument XAUUSD, timeframe D1, 3000 bars from the Exness demo feed, 2017-03-19 to
2026-12-28, cost 2.5 bps, both strategies at their base parameters
(TURTLE55: 55/20/2.0/2R; DONCHIAN: 20/14/200/2.0/2R/CLV 0.65/band on).

| Strategy | Trades | Net R | Avg R | Max DD (R) |
|---|---|---|---|---|
| TURTLE55 | 73 | +44.15 | 0.605 | 3.07 |
| DONCHIAN-VOLREGIME | 52 | +27.74 | 0.533 | 3.06 |

Train 2017-01-01..2023-12-31 / test 2024-01-01..2026-12-28, by entry date:
TURTLE55 47 trades +16.36R / 26 trades +27.79R;
DONCHIAN 32 trades +11.89R / 20 trades +15.85R.
