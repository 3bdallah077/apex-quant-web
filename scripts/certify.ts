/**
 * Apply the owner's certification bar (2026-12-28) to every candidate row.
 *   DSR >= 0.60 · Monte Carlo P(+) >= 0.97 · walk-forward >= 4/5 folds positive
 *   parameter variants >= 95% positive · 95% drawdown at 0.5% risk <= 6%
 *   net positive in-sample AND out-of-sample
 * Certification means valid for paper recommendations with higher statistical
 * confidence. It is not a profit guarantee.
 */
import { readFileSync, writeFileSync } from "node:fs";

type Stat = {
  strategy: string; asset: string; frame: number; trades: number;
  netR: number; isNetR: number; oosNetR: number; candidate?: boolean; certified?: boolean;
  certification?: Record<string, unknown>;
};
type Robust = {
  rows: { key: string; mc: { pPositive: number; dd95: number }; dsr: { dsr: number }; foldsPositive: number }[];
  sensitivity: { market: string; positiveShare: number }[];
};

const stats = JSON.parse(readFileSync("src/engine/stats.json", "utf8")) as Stat[];
const robust = JSON.parse(readFileSync("data/stage6-robust.json", "utf8")) as Robust;
const byKey = new Map(robust.rows.map((r) => [r.key, r]));
const sens = new Map(robust.sensitivity.map((s) => [s.market, s.positiveShare]));

const MIN = { dsr: 0.6, mc: 0.97, folds: 4, sens: 0.95, ddPct: 6 };

for (const s of stats) {
  const key = `${s.asset}:${s.frame} ${s.strategy}`;
  const r = byKey.get(key);
  const positiveShare = sens.get(`${s.asset}:${s.frame}`);
  if (!r) {
    s.certification = { evaluated: false, reason: "no robustness study for this market" };
    if (s.certified) s.certified = false;
    continue;
  }
  const ddPct = +(r.mc.dd95 * 0.5).toFixed(1);
  const passed: string[] = [];
  const failed: string[] = [];
  const check = (name: string, ok: boolean, value: string) => (ok ? passed : failed).push(`${name} ${value}`);
  check("DSR", r.dsr.dsr >= MIN.dsr, `${r.dsr.dsr} (min ${MIN.dsr})`);
  check("MC", r.mc.pPositive >= MIN.mc, `${r.mc.pPositive} (min ${MIN.mc})`);
  check("WF", r.foldsPositive >= MIN.folds, `${r.foldsPositive}/5 (min 4)`);
  if (positiveShare === undefined) failed.push("SENS no parameter sweep for this market");
  else check("SENS", positiveShare >= MIN.sens, `${Math.round(positiveShare * 100)}% (min 95%)`);
  check("DD", ddPct <= MIN.ddPct, `${ddPct}% (max ${MIN.ddPct}%)`);
  check("IS/OOS", s.isNetR > 0 && s.oosNetR > 0, `${s.isNetR}R / ${s.oosNetR}R`);
  if (s.trades < 15) failed.push(`sample ${s.trades} trades — below the 15-trade candidacy floor`);
  if (s.candidate !== true && s.trades >= 15 && failed.length === 0) failed.push("not a candidate row");

  s.certification = {
    evaluated: true,
    dsr: r.dsr.dsr,
    mc: r.mc.pPositive,
    folds: r.foldsPositive,
    sensPct: positiveShare === undefined ? null : Math.round(positiveShare * 100),
    ddPct,
    isNetR: s.isNetR,
    oosNetR: s.oosNetR,
    passed,
    failed,
    note:
      "الاعتماد = صالح لتوصيات ورقية بثقة إحصائية أعلى، مش ضمان ربح. " +
      "certified = valid for paper recommendations with higher statistical confidence, not a profit guarantee.",
  };
  // Only a row already trading as a candidate can be certified by this bar.
  const eligible = s.candidate === true;
  s.certified = eligible && failed.length === 0;
  if (s.certified) {
    s.candidate = true;
    console.log(`CERTIFIED ${key} n=${s.trades} net=${s.netR}`);
  } else {
    console.log(`candidate ${key} n=${s.trades} failed: ${failed.join(" · ")}`);
  }
}
writeFileSync("src/engine/stats.json", JSON.stringify(stats, null, 1));
console.log("stats.json written");
