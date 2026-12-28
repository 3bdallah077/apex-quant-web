export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const symbol = url.searchParams.get("symbol") ?? "GC=F";
  const target = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=2y`;
  const started = Date.now();
  try {
    const res = await fetch(target, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
      headers: { "user-agent": "Mozilla/5.0 (compatible; apex-quant/1.0)" },
    });
    const text = await res.text();
    let bars = 0;
    try {
      const j = JSON.parse(text) as { chart?: { result?: { timestamp?: number[] }[] } };
      bars = j.chart?.result?.[0]?.timestamp?.length ?? 0;
    } catch {
      bars = -1;
    }
    return Response.json({ ok: res.ok, status: res.status, bars, ms: Date.now() - started, sample: text.slice(0, 160) });
  } catch (error) {
    return Response.json({
      ok: false,
      status: 0,
      ms: Date.now() - started,
      error: error instanceof Error ? error.message.slice(0, 120) : "error",
    });
  }
}
