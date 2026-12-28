/**
 * Universe scan: the two daily strategies over 23 markets, each with its own
 * cost, in-sample and out-of-sample separately, plus a 3x cost stress.
 *
 * Costs are round-trip basis points for the venue the engine could actually
 * trade that market on: index/metals/energy futures (tick-based, one tick
 * crossed plus commission), retail FX spreads, and the measured Kraken taker
 * cost for crypto (52bps round trip, from the live books).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const data = JSON.parse(readFileSync("data/universe.json", "utf8")) as Record<string, Raw[]>;
const FRAME = 1440;
const WINDOW = 400;

const MARKETS: { sym: string; label: string; cls: string; bps: number; costNote: string; funding: number }[] = [
  { sym: "^GSPC", label: "US500", cls: "مؤشرات", bps: 2, costNote: "ES: tick 0.25/5000=0.5bp + عمولة", funding: 0 },
  { sym: "^NDX", label: "NAS100", cls: "مؤشرات", bps: 2, costNote: "NQ: tick 0.25/20000=0.1bp + عمولة", funding: 0 },
  { sym: "^GDAXI", label: "DAX", cls: "مؤشرات", bps: 3, costNote: "FDAX: tick 1/24000=0.4bp + عمولة", funding: 0 },
  { sym: "^FTSE", label: "FTSE", cls: "مؤشرات", bps: 3, costNote: "Z: tick 0.5/9500=0.5bp + عمولة", funding: 0 },
  { sym: "^N225", label: "Nikkei", cls: "مؤشرات", bps: 4, costNote: "NIY: tick 5/50000=1bp + عمولة", funding: 0 },
  { sym: "GC=F", label: "XAU", cls: "معادن", bps: 2, costNote: "GC: tick 0.1/3600=0.3bp + عمولة", funding: 0 },
  { sym: "SI=F", label: "XAG", cls: "معادن", bps: 4, costNote: "SI: tick 0.005/30=1.7bp", funding: 0 },
  { sym: "HG=F", label: "Copper", cls: "معادن", bps: 3, costNote: "HG: tick 0.0005/4.2=1.2bp", funding: 0 },
  { sym: "CL=F", label: "WTI", cls: "طاقة", bps: 4, costNote: "CL: tick 0.01/60=1.7bp", funding: 0 },
  { sym: "BZ=F", label: "Brent", cls: "طاقة", bps: 4, costNote: "BZ: tick 0.01/64=1.6bp", funding: 0 },
  { sym: "NG=F", label: "NatGas", cls: "طاقة", bps: 8, costNote: "NG: tick 0.001/3.5=2.9bp", funding: 0 },
  { sym: "EURUSD=X", label: "EURUSD", cls: "عملات", bps: 2, costNote: "سبريد تجزئة ~0.2 نقطة", funding: 0 },
  { sym: "GBPUSD=X", label: "GBPUSD", cls: "عملات", bps: 3, costNote: "سبريد تجزئة ~0.3 نقطة", funding: 0 },
  { sym: "JPY=X", label: "USDJPY", cls: "عملات", bps: 3, costNote: "سبريد تجزئة ~0.4 نقطة", funding: 0 },
  { sym: "AUDUSD=X", label: "AUDUSD", cls: "عملات", bps: 3, costNote: "سبريد تجزئة ~0.3 نقطة", funding: 0 },
  { sym: "USDCAD=X", label: "USDCAD", cls: "عملات", bps: 3, costNote: "سبريد تجزئة ~0.4 نقطة", funding: 0 },
  { sym: "USDCHF=X", label: "USDCHF", cls: "عملات", bps: 3, costNote: "سبريد تجزئة ~0.4 نقطة", funding: 0 },
  { sym: "BTC-USD", label: "BTC", cls: "كريبتو", bps: 52, costNote: "Kraken taker مقاس من الدفتر", funding: 0.0003 },
  { sym: "ETH-USD", label: "ETH", cls: "كريبتو", bps: 52, costNote: "Kraken taker مقاس من الدفتر", funding: 0.0003 },
  { sym: "SOL-USD", label: "SOL", cls: "كريبتو", bps: 52, costNote: "Kraken taker مقاس من الدفتر", funding: 0.0003 },
  { sym: "XRP-USD", label: "XRP", cls: "كريبتو", bps: 52, costNote: "Kraken taker مقاس من الدفتر", funding: 0.0003 },
  { sym: "ADA-USD", label: "ADA", cls: "كريبتو", bps: 52, costNote: "Kraken taker مقاس من الدفتر", funding: 0.0003 },
  { sym: "BNB-USD", label: "BNB", cls: "كريبتو", bps: 52, costNote: "Kraken taker مقاس من الدفتر", funding: 0.0003 },
];

function toBars(rows: Raw[]): Bar[] {
  const base = rows[0].time;
  return rows.map((r, i) => ({
    time: base + i * FRAME * 60,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
}

type Trade = { t: number; net: number; gross: number };

function run(
  rows: Raw[],
  strategyId: string,
  exitChannel: boolean,
  bps: number,
  funding: number,
): Trade[] {
  const strategy = STRATEGIES.find((s) => s.id === strategyId);
  if (!strategy || !rows?.length) return [];
  const bars = toBars(rows);
  const realT = rows.map((r) => r.time);
  const out: Trade[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number; idx: number } | null = null;

  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open;
    const h = +b.high;
    const l = +b.low;
    const c = +b.close;
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? l <= pos.stop : h >= pos.stop;
      const targetHit = long ? h >= pos.target : l <= pos.target;
      let ruleExit = false;
      if (exitChannel && i >= 21) {
        const ch = bars.slice(i - 20, i);
        const low20 = Math.min(...ch.map((x) => +x.low));
        const high20 = Math.max(...ch.map((x) => +x.high));
        ruleExit = long ? c < low20 : c > high20;
      }
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        if (stopHit) {
          const gapped = long ? o < pos.stop : o > pos.stop;
          exit = gapped ? o : pos.stop;
        } else if (ruleExit && !targetHit) {
          exit = c;
        }
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        const cost = (pos.entry * bps) / 10000 / pos.risk;
        const days = Math.max(0, (realT[i] - realT[pos.idx]) / 86400);
        const fund = long ? 0 : (pos.entry * funding * days) / pos.risk;
        out.push({ t: pos.t, net: gross - cost - fund, gross });
        pos = null;
        continue;
      }
      continue;
    }
    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = strategy.plan(window, FRAME, { asset: "UNIVERSE" });
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0) || !Number.isFinite(entry)) continue;
    pos = {
      side: plan.side,
      entry,
      risk,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: realT[i + 1],
      idx: i + 1,
    };
  }
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);

function stats(ts: Trade[], cut: number) {
  const net = ts.map((t) => t.net);
  const gross = ts.map((t) => t.gross);
  const m = mean(net);
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const x of net) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  const win = net.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const loss = Math.abs(net.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  const isTs = ts.filter((t) => t.t < cut).map((t) => t.net);
  const oosTs = ts.filter((t) => t.t >= cut).map((t) => t.net);
  return {
    n: net.length,
    win: net.length ? +((100 * net.filter((x) => x > 0).length) / net.length).toFixed(1) : 0,
    netR: +m.toFixed(3),
    grossR: +mean(gross).toFixed(3),
    pf: loss > 0 ? +(win / loss).toFixed(2) : 0,
    dd: +dd.toFixed(1),
    t: net.length > 1 && sd(net) > 0 ? +(m / (sd(net) / Math.sqrt(net.length))).toFixed(2) : 0,
    isN: isTs.length,
    isR: +mean(isTs).toFixed(3),
    oosN: oosTs.length,
    oosR: +mean(oosTs).toFixed(3),
  };
}

const strategies: { id: string; exit: boolean; short: string }[] = [
  { id: "TURTLE55-v1", exit: true, short: "TURTLE" },
  { id: "DONCHIAN20x10-VOLREGIME-v1", exit: false, short: "DONCH" },
  { id: "DONCHIAN20x10-v1", exit: false, short: "DONPLN" },
];

const results: Record<string, unknown>[] = [];
console.log("=== universe scan, daily, 5y, net of each market's own cost");
for (const m of MARKETS) {
  const rows = data[m.sym];
  if (!rows?.length) {
    console.log(`missing data ${m.sym}`);
    continue;
  }
  const cut = rows[Math.floor(rows.length * 0.7)].time;
  for (const s of strategies) {
    const ts = run(rows, s.id, s.exit, m.bps, m.funding);
    const st = stats(ts, cut);
    const stress = stats(run(rows, s.id, s.exit, m.bps * 3, m.funding), cut);
    const pass =
      st.n >= 15 && st.netR >= 0.15 && st.isR > 0 && st.oosR > 0 && st.t >= 1.5 && stress.netR > 0;
    results.push({
      market: m.label,
      sym: m.sym,
      cls: m.cls,
      strategy: s.id,
      bps: m.bps,
      costNote: m.costNote,
      ...st,
      stressNetR: stress.netR,
      pass,
    });
    console.log(
      `${m.label.padEnd(8)} ${s.short.padEnd(6)} n=${String(st.n).padStart(3)} win=${String(st.win).padStart(5)}% net=${String(st.netR).padStart(6)}R gross=${String(st.grossR).padStart(6)}R PF=${String(st.pf).padStart(4)} DD=${String(st.dd).padStart(5)} t=${String(st.t).padStart(5)} | IS ${String(st.isR).padStart(6)}(${String(st.isN).padStart(2)}) OOS ${String(st.oosR).padStart(6)}(${String(st.oosN).padStart(2)}) | 3x ${String(stress.netR).padStart(6)}R${pass ? "  <= PASS" : ""}`,
    );
  }
}

writeFileSync("data/universe-scan.json", JSON.stringify(results, null, 1));
const passes = results.filter((r) => r.pass);
console.log(`\n=== pass: ${passes.length}`);
for (const p of passes) console.log(`  ${p.market} ${p.strategy} net=${p.netR}R n=${p.n} IS=${p.isR} OOS=${p.oosR}`);
