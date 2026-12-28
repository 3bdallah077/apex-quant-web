import { z } from "zod";
import { price, validate } from "@/engine/core";
export async function GET() {
  const key = process.env.TWELVE_DATA_KEY;
  if (!key) return Response.json({ status: "UNAVAILABLE" }, { status: 503 });
  try {
    const r = await fetch(
      "https://api.twelvedata.com/time_series?symbol=EUR%2FUSD&interval=1h&outputsize=120&timezone=UTC",
      {
        headers: { Authorization: `apikey ${key}` },
        signal: AbortSignal.timeout(5000),
        next: { revalidate: 300 },
      },
    );
    if (!r.ok) throw Error();
    const { values } = z
      .object({
        meta: z.object({
          symbol: z.literal("EUR/USD"),
          interval: z.literal("1h"),
        }),
        values: z.array(
          z.object({
            datetime: z.string(),
            high: price,
            low: price,
            open: price,
            close: price,
          }),
        ),
      })
      .parse(await r.json());
    const rows = values
      .reverse()
      .map((v, i) => ({
        ...v,
        time: Date.parse(v.datetime.replace(" ", "T") + "Z") / 1000,
        confirmed: i < values.length - 1,
        volume: null,
      }));
    return Response.json({
      source: "Twelve Data",
      decision: "NO_TRADE",
      ...validate(rows, 60),
    });
  } catch {
    return Response.json({ status: "UNAVAILABLE" }, { status: 503 });
  }
}
