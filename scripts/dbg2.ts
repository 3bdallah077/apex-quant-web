import { readFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";
type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/gold-daily-10y.json", "utf8")) as Record<string, R[]>;
const rows = D["GC=F"].filter((r) => r.time >= Date.UTC(2017, 0, 1) / 1000);
console.log("rows", rows.length, new Date(rows[0].time * 1000).toISOString(), new Date(rows[rows.length-1].time*1000).toISOString());
const mk = (real: boolean) => rows.map((r, i) => ({ time: real ? r.time : rows[0].time + i*86400, open:String(r.open), high:String(r.high), low:String(r.low), close:String(r.close), volume:String(r.volume??0), confirmed: i<rows.length-1 })) as unknown as Bar[];
for (const real of [false, true]) {
  const bars = mk(real);
  for (const id of ["DONCHIAN20x10-v1","DONCHIAN20x10-VOLREGIME-v1","TURTLE55-v1"]) { const s = STRATEGIES.find(x=>x.id===id)!;
  let plans=0;
  for (let i=s.minBars;i<bars.length-1;i++){ if (s.plan(bars.slice(Math.max(0,i+1-400),i+1),1440,{asset:"XAU"})) plans++; }
  console.log("real",real,id,"plans",plans); }
}
