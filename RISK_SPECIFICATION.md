# Risk
Linear USD contracts only. Budget = equity × percent/100, max 2%. Per-contract loss = absolute entry-to-stop distance × units + supplied round-trip cost including spread, financing, slippage, fees. Tick alignment mandatory. Floor quantity to step, then recompute loss; reject zero, missing fields and excessive risk. No gap protection. Not broker qualification.

Paper manual BTC: USD 10,000 virtual starting cash, one unleveraged long, top visible REST depth, no borrowing, minimum and increment verified, online status, response age and liquidity gates. Buy at ask / sell at bid plus hypothetical 40 bps per side. No guaranteed fills or automatic protection. Independent from signal engine. Portfolio risk, FX conversion, drawdown control, stop management missing.
