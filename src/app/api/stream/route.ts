import { listen } from "@/engine/feed";
export const dynamic = "force-dynamic";
export function GET(req: Request) {
  let stop = () => {};
  return new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        function write(data: string) {
          try {
            controller.enqueue(encoder.encode(data));
          } catch {
            stop();
          }
        }
        const off = listen((s) => write(`data: ${JSON.stringify(s)}\n\n`));
        const interval = setInterval(() => write(": ping\n\n"), 10000);
        stop = () => {
          clearInterval(interval);
          off();
        };
        req.signal.addEventListener("abort", stop, { once: true });
        write(": start\n\n");
      },
      cancel() {
        stop();
      },
    }),
    {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store,no-transform",
        "X-Accel-Buffering": "no",
      },
    },
  );
}
