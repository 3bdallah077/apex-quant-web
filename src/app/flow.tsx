import { useEffect, useState } from "react";
import { Waves } from "lucide-react";
import type { StreamData } from "@/engine/feed";
import type { T } from "./chart";
export function useFeed() {
  const [value, set] = useState<StreamData | null>(null);
  useEffect(() => {
    let es: EventSource | undefined;
    function connect() {
      es?.close();
      if (document.hidden) {
        set(null);
        return;
      }
      es = new EventSource("/api/stream");
      es.onmessage = (e) => set(JSON.parse(e.data));
      es.onerror = () => set(null);
    }
    connect();
    document.addEventListener("visibilitychange", connect);
    return () => {
      document.removeEventListener("visibilitychange", connect);
      es?.close();
    };
  }, []);
  return value;
}
export function Flow({
  v,
  now,
  t,
}: {
  v: StreamData | null;
  now: number;
  t: T;
}) {
  const book = v && Math.abs(now - v.at) < 10000 ? v.book : null;
  return (
    <section className="panel flow">
      <div className="row">
        <h2>
          <Waves />
          {t("سيولة البيتكوين", "Bitcoin liquidity")}
        </h2>
        <small>Kraken · BTC/USD · L2</small>
      </div>
      {book && v ? (
        <>
          <div className="row" dir="ltr">
            <b className="green">
              Bid {book.bid} · {book.bidDepth} BTC
            </b>
            <b className="red">
              Ask {book.ask} · {book.askDepth} BTC
            </b>
          </div>
          <div className="depth">
            <div style={{ width: (100 + Number(book.imbalance)) / 2 + "%" }} />
          </div>
          <div className="row">
            <small>
              {t("اختلال أول ١٠ مستويات", "Top 10 imbalance")}:{" "}
              <bdi>{book.imbalance}%</bdi>
            </small>
            <small>
              {t("السعر الموزون", "Microprice")}: {book.microprice}
            </small>
            <small>
              {t(
                "صافي الصفقات المرصودة منذ الاتصال فقط",
                "Observed delta this connection only",
              )}
              :{" "}
              <bdi>
                {v.delta} BTC ({v.count})
              </bdi>
            </small>
          </div>
        </>
      ) : (
        <small>
          {t("لا يوجد دفتر متزامن حديث.", "No recent synchronized book.")}
        </small>
      )}
    </section>
  );
}
