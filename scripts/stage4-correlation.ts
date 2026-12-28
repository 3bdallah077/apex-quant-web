/**
 * Stage 4 — correlation and portfolio risk.
 *
 * 1) Daily-return correlation matrix across the markets we trade and the ones
 *    that drive them (S&P, dollar), over the full window and over rolling 30/90
 *    day windows.
 * 2) What simultaneous 1%-risk positions actually add up to, using the
 *    correlation matrix (portfolio sigma = 1% * sqrt(w' C w)).
 */
import { readFileSync } from "node:fs";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const U = JSON.parse(readFileSync("data/universe.json", "utf8")) as Record<string, R[]>;

const SYMS: { sym: string; label: string }[] = [
  { sym: "BTC-USD", label: "BTC" },
  { sym: "ETH-USD", label: "ETH" },
  { sym: "BNB-USD", label: "BNB" },
  { sym: "SOL-USD", label: "SOL" },
  { sym: "GC=F", label: "الذهب" },
  { sym: "^GSPC", label: "US500" },
  { sym: "EURUSD=X", label: "EURUSD" },
  { sym: "^N225", label: "Nikkei" },
];

// daily returns keyed by UTC day so the series align across markets
const returns = new Map<string, Map<number, number>>();
for (const s of SYMS) {
  const rows = U[s.sym];
  if (!rows?.length) continue;
  const m = new Map<number, number>();
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1].close;
    if (!(prev > 0)) continue;
    m.set(Math.floor(rows[i].time / 86400), rows[i].close / prev - 1);
  }
  returns.set(s.label, m);
}

const labels = [...returns.keys()];
const common = (a: string, b: string) => {
  const A = returns.get(a)!;
  const B = returns.get(b)!;
  const out: [number, [number, number]][] = [];
  for (const [k, v] of A) {
    const w = B.get(k);
    if (w !== undefined) out.push([k, [v, w]]);
  }
  // keep calendar order: rolling windows need it
  return out.sort((x, y) => x[0] - y[0]).map((x) => x[1]);
};
const corr = (pairs: [number, number][]) => {
  const n = pairs.length;
  if (n < 20) return NaN;
  const mx = pairs.reduce((s, p) => s + p[0], 0) / n;
  const my = pairs.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [x, y] of pairs) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
};

console.log("=== المرحلة ٤: مصفوفة الارتباط (عوائد يومية، 5 سنين)");
const header = ["      ", ...labels.map((l) => l.padStart(7))].join("");
console.log(header);
const C: Record<string, Record<string, number>> = {};
for (const a of labels) {
  const row = [a.padEnd(6)];
  for (const b of labels) {
    const c = a === b ? 1 : corr(common(a, b));
    C[a] = C[a] ?? {};
    C[a][b] = c;
    row.push((Number.isFinite(c) ? c.toFixed(2) : "—").padStart(7));
  }
  console.log(row.join(""));
}

/* rolling windows for the pairs that matter */
console.log("\n=== ارتباط متحرك (متوسط 30 و90 يوم)");
const rolling = (a: string, b: string) => {
  const pairs = common(a, b);
  const out30: number[] = [];
  const out90: number[] = [];
  for (let i = 30; i <= pairs.length; i += 1) out30.push(corr(pairs.slice(i - 30, i)));
  for (let i = 90; i <= pairs.length; i += 1) out90.push(corr(pairs.slice(i - 90, i)));
  const avg = (xs: number[]) => xs.filter((x) => Number.isFinite(x)).reduce((s, x) => s + x, 0) / xs.filter((x) => Number.isFinite(x)).length;
  const hi30 = Math.max(...out30.filter((x) => Number.isFinite(x)));
  const lo30 = Math.min(...out30.filter((x) => Number.isFinite(x)));
  return { avg30: avg(out30), avg90: avg(out90), hi30, lo30 };
};
for (const [a, b] of [
  ["BTC", "ETH"],
  ["BTC", "BNB"],
  ["BTC", "الذهب"],
  ["ETH", "الذهب"],
  ["BTC", "US500"],
  ["الذهب", "US500"],
  ["الذهب", "EURUSD"],
] as const) {
  const r = rolling(a, b);
  console.log(
    `  ${(a + " ↔ " + b).padEnd(16)} 30يوم ${r.avg30.toFixed(2)} (مدى ${r.lo30.toFixed(2)} لـ ${r.hi30.toFixed(2)}) · 90يوم ${r.avg90.toFixed(2)}`,
  );
}

/* what simultaneous 1% risk adds up to */
const riskOf = (group: string[]) => {
  const n = group.length;
  let sum = 0;
  for (const a of group) for (const b of group) sum += a === b ? 1 : C[a]?.[b] ?? 0;
  return Math.sqrt(sum) * 1; // each position risks 1%
};
console.log("\n=== لو كل المرشحين فتحوا في نفس الوقت، كل واحد بمخاطرة 1%");
const groups: [string, string[]][] = [
  ["BTC لوحده", ["BTC"]],
  ["BTC + ETH", ["BTC", "ETH"]],
  ["BTC + ETH + BNB", ["BTC", "ETH", "BNB"]],
  ["التلاتة + الذهب", ["BTC", "ETH", "BNB", "الذهب"]],
  ["كل الكريبتو المتاح", ["BTC", "ETH", "BNB", "SOL"]],
];
for (const [label, g] of groups) {
  const sigma = riskOf(g);
  console.log(`  ${label.padEnd(22)} مخاطرة مجمعة ≈ ${sigma.toFixed(2)}% (${g.length} صفقات بمخاطرة 1% لكل واحدة)`);
}
console.log("\n=== أسوأ تجميع فعلي: ارتباط الكريبتو مع بعضه");
const crypto = ["BTC", "ETH", "BNB", "SOL"];
let s2 = 0;
for (const a of crypto) for (const b of crypto) s2 += a === b ? 1 : C[a]?.[b] ?? 0;
console.log(`  أربع عملات كريبتو بمخاطرة 1% لكل واحدة = ${Math.sqrt(s2).toFixed(2)}% مخاطرة مجمعة`);
