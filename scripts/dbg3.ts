import { readFileSync } from "node:fs";
type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/gold-daily-10y.json", "utf8")) as Record<string, R[]>;
const rows = D["GC=F"];
let brkHi = 0, brkLo = 0;
for (let i = 60; i < rows.length; i++) {
  const hi = Math.max(...rows.slice(i - 20, i).map((r) => r.high));
  const lo = Math.min(...rows.slice(i - 20, i).map((r) => r.low));
  const px = rows[i].close;
  if (px > hi) brkHi++;
  if (px < lo) brkLo++;
}
console.log("raw breaks hi/lo:", brkHi, brkLo, "rows", rows.length);
const y = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, R[]>;
const xr = y["XAU:1d"];
let bh = 0, bl = 0;
for (let i = 60; i < xr.length; i++) {
  const hi = Math.max(...xr.slice(i - 20, i).map((r) => r.high));
  const lo = Math.min(...xr.slice(i - 20, i).map((r) => r.low));
  const px = xr[i].close;
  if (px > hi) bh++;
  if (px < lo) bl++;
}
console.log("yahoo.json XAU:1d breaks hi/lo:", bh, bl, "rows", xr.length, "sample", JSON.stringify(xr[0]), JSON.stringify(rows[0]));
