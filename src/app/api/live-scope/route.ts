import statsFile from "@/engine/stats.json";

export const dynamic = "force-dynamic";

type Stat = {
  strategy: string; asset: string; frame: number; trades: number; netR: number;
  totalR?: number; dsr?: number; source?: string; period?: string; testedAt?: string;
  certified?: boolean; researchOnly?: boolean; researchReason?: string;
  dsrTrials?: number;
  dsrFamily?: string;
  dsrWideScanRange?: string;
  dsrWideScanNote?: string;
  isOos?: { series: string; split: { train: string; test: string }; train: { trades: number; avgR: number; totalR: number; maxDD: number }; test: { trades: number; avgR: number; totalR: number; maxDD: number } };
};

/** The strategies the live engine is allowed to emit, with their current numbers. */
export async function GET() {
  const all = statsFile as Stat[];
  const rows = all.filter((r) => r.researchOnly === false);
  return Response.json(
    {
      live: rows.map((r) => ({
        strategy: r.strategy,
        asset: r.asset,
        frame: r.frame,
        trades: r.trades,
        netR: r.netR,
        totalR: r.totalR ?? null,
        dsr: r.dsr ?? null,
        source: r.source ?? null,
        period: r.period ?? null,
        testedAt: r.testedAt ?? null,
        certified: r.certified === true,
        dsrTrials: r.dsrTrials ?? null,
        dsrFamily: r.dsrFamily ?? null,
        dsrWideScanRange: r.dsrWideScanRange ?? null,
        dsrWideScanNote: r.dsrWideScanNote ?? null,
        isOos: r.isOos ?? null,
      })),
      stopped: all.filter((r) => r.researchOnly === true).length,
      // Strategies that were live and left the live set: kept on screen with
      // their numbers and the condition they failed.
      dropped: all
        .filter((r) => (r as Stat & { wasLive?: boolean }).wasLive === true)
        .map((r) => ({
          strategy: r.strategy,
          asset: r.asset,
          frame: r.frame,
          trades: r.trades,
          netR: r.netR,
          totalR: r.totalR ?? null,
          dsr: r.dsr ?? null,
          reason: r.researchReason ?? null,
        })),
      note: "الاعتماد = صالح لتوصيات ورقية بثقة إحصائية أعلى، مش ضمان ربح.",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
