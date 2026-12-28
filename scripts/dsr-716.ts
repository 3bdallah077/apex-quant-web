/**
 * Deflated Sharpe for TURTLE55 on XAU daily when the trial count grows to 716
 * (358 symbols x 2 strategies) instead of 52.
 *
 * The trial-SR dispersion is not published, so it is inferred from the two DSR
 * values that were: DONCHIAN 0.7136 at N=52 and TURTLE 0.94 at N=52. If both
 * imply the same dispersion, the same dispersion is used for N=716.
 */
import { readFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/gold-daily-exness.json", "utf8")) as Record<string, R[]>;
const rows = D["XAUUSD"];
const BPS = 2.5;

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const skewOf = (xs: number[]) => { const m = mean(xs), s = sd(xs); return s > 0 ? xs.reduce((a, x) => a + ((x - m) / s) ** 3, 0) / xs.length : 0; };
const kurtOf = (xs: number[]) => { const m = mean(xs), s = sd(xs); return s > 0 ? xs.reduce((a, x) => a + ((x - m) / s) ** 4, 0) / xs.length : 3; };
const Phi = (z: number) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
};
function PhiInv(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p <= 0) return -8;
  if (p >= 1) return 8;
  if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

function series(id: string): number[] {
  const s = STRATEGIES.find((x) => x.id === id)!;
  const bars = rows.map((r, i) => ({ time: r.time, open: String(r.open), high: String(r.high), low: String(r.low), close: String(r.close), volume: String(r.volume ?? 0), confirmed: i < rows.length - 1 })) as unknown as Bar[];
  const out: number[] = [];
  let pos: { side: 1 | -1; entry: number; stop: number; target: number; risk: number } | null = null;
  let i = s.minBars;
  while (i < bars.length - 1) {
    const b = bars[i];
    if (pos) {
      const long = pos.side === 1;
      const stopHit = long ? +b.low <= pos.stop : +b.high >= pos.stop;
      const targetHit = long ? +b.high >= pos.target : +b.low <= pos.target;
      if (stopHit || targetHit) {
        const exit = stopHit ? pos.stop : pos.target;
        out.push((((exit - pos.entry) * pos.side) / pos.risk) - (pos.entry * BPS) / 10000 / pos.risk);
        pos = null;
        i += 1; // spec §9: the exit bar itself may carry the next decision
        continue;
      }
      i += 1;
      continue;
    }
    const plan = s.plan(bars.slice(Math.max(0, i + 1 - 400), i + 1), 1440, { asset: "XAU" });
    if (!plan) { i += 1; continue; }
    const entry = +bars[i + 1].open;
    const stop = plan.stop;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) { i += 1; continue; }
    pos = { side: plan.side === "BUY" ? 1 : -1, entry, stop, target: plan.target, risk };
    i += 1;
  }
  return out;
}

const gamma = 0.5772156649;
const sr0Factor = (n: number) => (1 - gamma) * PhiInv(1 - 1 / n) + gamma * PhiInv(1 - 1 / (n * Math.E));
function dsr(nets: number[], trials: number, sdSr: number): number {
  const m = mean(nets), s = sd(nets), sr = m / s, skew = skewOf(nets), kurt = kurtOf(nets);
  const sr0 = sdSr * sr0Factor(trials);
  const denom = Math.sqrt(Math.max(1e-9, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  return Phi(((sr - sr0) * Math.sqrt(nets.length - 1)) / denom);
}

const turtle = series("TURTLE55-v1");
const donch = series("DONCHIAN20x10-VOLREGIME-v1");
const statsOf = (xs: number[]) => ({ n: xs.length, sr: +(mean(xs) / sd(xs)).toFixed(4), skew: +skewOf(xs).toFixed(2), kurt: +kurtOf(xs).toFixed(2) });
console.log("TURTLE", statsOf(turtle), "DONCHIAN", statsOf(donch));

// Infer the trial-SR dispersion from the published DSR values at N=52.
function inferSdSr(nets: number[], trials: number, targetDsr: number): number {
  let lo = 1e-6, hi = 5;
  for (let k = 0; k < 200; k += 1) {
    const mid = (lo + hi) / 2;
    if (dsr(nets, trials, mid) > targetDsr) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
const sdT = inferSdSr(turtle, 52, 0.94);
const sdD = inferSdSr(donch, 52, 0.7136);
console.log(`implied trial-SR sd: turtle ${sdT.toFixed(4)} · donchian ${sdD.toFixed(4)}`);
const sdUse = (sdT + sdD) / 2;
for (const trials of [52, 100, 358, 716]) {
  console.log(`trials=${String(trials).padStart(3)}  TURTLE DSR=${dsr(turtle, trials, sdUse).toFixed(4)}  DONCHIAN DSR=${dsr(donch, trials, sdUse).toFixed(4)}`);
}
