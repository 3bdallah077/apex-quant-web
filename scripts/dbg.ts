import { readFileSync } from "node:fs";
import { analyze } from "../src/engine/analysis";
import { STRATEGIES } from "../src/engine/strategies-run";

const data = JSON.parse(readFileSync("data/yahoo.json", "utf8"));
for (const key of ["EUR:1d", "XAU:1d", "BTC:1d"]) {
  const rows = data[key].slice(0, 400);
  const bars = rows.map((r: any, i: number) => ({
    time: r.time, open: String(r.open), high: String(r.high), low: String(r.low),
    close: String(r.close), volume: String(r.volume ?? 0), confirmed: i < rows.length - 1,
  })) as any;
  const a = analyze(bars, 1440);
  const plans = STRATEGIES.map((s) => {
    try { const p = s.plan(bars, 1440); return `${s.id}:${p ? p.side : "null"}`; }
    catch (e) { return `${s.id}:ERR ${(e as Error).message}`; }
  });
  console.log(key, "bars", bars.length, "analyze", a ? JSON.stringify({ atr: a.atr, rsi: a.rsi, trend: a.trend, fast: a.fast, slow: a.slow }) : null);
  console.log("  ", plans.join(" | "));
}
