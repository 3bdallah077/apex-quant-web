"use client";
import { useEffect, useState, useRef } from "react";
import {
  LayoutDashboard,
  ChartCandlestick,
  Radio,
  Ellipsis,
  Globe2,
  Settings2,
  Bell,
  RefreshCw,
  ArrowUpRight,
  ArrowDownRight,
  Activity,
  Info,
  TrendingUp,
  TrendingDown,
  MoveHorizontal,
  Waves,
  ShieldCheck,
  Layers3,
  Clock3,
  ChevronLeft,
  ChartNoAxesColumn,
  ScanLine,
  TriangleAlert,
  Bitcoin,
  Euro,
  Pause,
  Scale,
  FlaskConical,
  History,
  NotebookTabs,
  Settings,
  Download,
  Database,
  CalendarDays,
} from "lucide-react";
import type { Market } from "@/engine/providers";
import { analyze } from "@/engine/analysis";
import { frames, labels } from "@/engine/core";
import Chart, { fmt, T } from "./chart";
import { useFeed, Flow } from "./flow";
import Drawer from "./drawer";
import { loadOfflineSnapshot, saveOfflineSnapshot } from "./offline-store";
export const names = (t: T) => [
  t("بيتكوين", "Bitcoin"),
  t("الذهب", "Gold"),
  t("يورو / دولار", "Euro / Dollar"),
];
export function Coin({ i }: { i: number }) {
  return (
    <span className={"coin coin" + i}>
      {i === 0 ? (
        <Bitcoin strokeWidth={2.7} />
      ) : i === 2 ? (
        <Euro strokeWidth={2.6} />
      ) : (
        <svg viewBox="0 0 32 32">
          <path
            d="M12 6h8l3 8H9zM5 16h8l3 8H2zm14 0h8l3 8H16z"
            fill="#6f4700"
            stroke="#ffcf56"
          />
        </svg>
      )}
    </span>
  );
}
function Spark({ m }: { m: Market }) {
  const v = m.bars.slice(-48).map((b) => +b.close),
    min = Math.min(...v),
    range = Math.max(...v) - min || 1;
  if (v.length < 2) return null;
  const points = v
    .map(
      (x, i) =>
        `${(i * 160) / (v.length - 1)},${53 - ((x - min) * 47) / range}`,
    )
    .join(" ");
  return (
    <svg
      className="spark"
      viewBox="0 0 160 66"
      preserveAspectRatio="none"
      aria-hidden
    >
      <defs>
        <linearGradient id={m.asset} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".28" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon
        points={"0,66 " + points + " 160,66"}
        fill={`url(#${m.asset})`}
      />
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
function Gauge({ value, t }: { value?: number; t: T }) {
  const angle = (value ?? 50) * 1.8;
  return (
    <div className="gauge">
      <svg viewBox="0 0 240 132">
        <defs>
          <linearGradient id="dial">
            <stop stopColor="#ff536b" />
            <stop offset=".24" stopColor="#fb825a" />
            <stop offset=".49" stopColor="#f8ce5c" />
            <stop offset=".7" stopColor="#72dcad" />
            <stop offset="1" stopColor="#00d7ac" />
          </linearGradient>
        </defs>
        <path
          d="M16 118A104 104 0 0 1 224 118"
          stroke={value === undefined ? "#43536a" : "url(#dial)"}
          fill="none"
          strokeWidth="12"
          pathLength="300"
          strokeDasharray="8 2"
        />
        <path
          d="M30 118A90 90 0 0 1 210 118"
          stroke="#8292a659"
          strokeWidth="1"
          fill="none"
        />
        {value !== undefined && (
          <g transform={`rotate(${angle} 120 118)`}>
            <circle
              cx="16"
              cy="118"
              r="8"
              fill="#101a2b"
              stroke="white"
              strokeWidth="3.5"
            />
          </g>
        )}
      </svg>
      <div>
        <strong>{value === undefined ? "—" : fmt(value, 1)}</strong>
        <small>{t("مؤشر القوة النسبية", "Relative strength")} (RSI)</small>
      </div>
    </div>
  );
}
export const tools = (t: T) =>
  [
    [t("مركز الاستراتيجيات", "Strategy center"), FlaskConical],
    [t("إدارة المخاطر", "Risk manager"), Scale],
    [t("الاختبار التاريخي", "Backtesting"), History],
    [t("أداء الاختبارات", "Research performance"), ChartNoAxesColumn],
    [t("التداول الورقي", "Paper trading"), NotebookTabs],
    [t("التقويم الاقتصادي", "Economic calendar"), CalendarDays],
    [t("التنبيهات", "Notifications"), Bell],
    [t("الإعدادات", "Settings"), Settings],
    [t("تشخيص البيانات", "Diagnostics"), Database],
    [t("التثبيت والتنزيل", "Install & download"), Download],
  ] as const;
export function trend(x: number | undefined, t: T) {
  return x === undefined
    ? "—"
    : x > 0
      ? t("صاعد", "Bullish")
      : x < 0
        ? t("هابط", "Bearish")
        : t("محايد", "Neutral");
}
export const color = (x?: number) => (x ? (x > 0 ? "green" : "red") : "gold");
export function Direction({ x }: { x?: number }) {
  return x ? x > 0 ? <TrendingUp /> : <TrendingDown /> : <MoveHorizontal />;
}
export type Analysis = ReturnType<typeof analyze>;
export default function Dashboard({
  initial,
  clock,
}: {
  initial: Market[];
  clock: number;
}) {
  const [markets, setMarkets] = useState(initial),
    [index, setIndex] = useState(0),
    [frame, setFrame] = useState(60),
    [other, setOther] = useState<Market>(),
    [panel, open] = useState(""),
    [en, english] = useState(false),
    [light, setLight] = useState(false),
    [now, setNow] = useState(clock),
    [updated, setUpdated] = useState(clock),
    [refresh, update] = useState(0),
    [loading, load] = useState(false),
    [matrix, setMatrix] = useState<Record<string, Analysis>>({}),
    [offline, setOffline] = useState(false),
    [cachedAt, setCachedAt] = useState<number | null>(null);
  const flow = useFeed();
  const t: T = (a, b) => (en ? b : a);
  const tick = useRef(0);
  const offset = useRef(0);
  const base = markets[index],
    asset = base.asset,
    m =
      frame === base.frame
        ? base
        : other?.asset === asset && other.frame === frame
          ? other
          : base,
    busy = m.frame !== frame,
    a = busy ? null : analyze(m.bars, frame),
    n = index === 2 ? 5 : 2;
  useEffect(() => {
    queueMicrotask(() => {
      english(localStorage.lang === "en");
      setLight(localStorage.theme === "light");
      const selected = Number(localStorage.apexAsset),
        saved = Number(localStorage.apexFrame);
      if (
        [0, 1, 2].includes(selected) &&
        frames.includes(saved) &&
        (selected !== 1 || saved === 1440)
      ) {
        setIndex(selected);
        setFrame(saved);
        document
          .querySelectorAll(".card")
          [selected]?.scrollIntoView({ inline: "start", block: "nearest" });
      }
    });
    navigator.serviceWorker?.register("/sw.js").catch(() => {});
    offset.current = clock - Date.now();
    const id = setInterval(() => {
      setNow(Date.now() + offset.current);
      if (++tick.current % 30 === 0 && !document.hidden) update((i) => i + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [clock]);
  useEffect(() => {
    document.documentElement.lang = en ? "en" : "ar";
    document.documentElement.dir = en ? "ltr" : "rtl";
  }, [en]);
  useEffect(() => {
    if (!refresh) return;
    const controller = new AbortController();
    const { signal } = controller;
    fetch("/api/markets", { signal })
      .then((r) => r.json())
      .then((v: Market[]) => {
        if (!signal.aborted && v.length === 3) {
          const ts = Date.now() + offset.current;
          setMarkets(v);
          setUpdated(ts);
          setOffline(false);
          setCachedAt(null);
          saveOfflineSnapshot(v, ts);
        }
      })
      .catch(async () => {
        if (!signal.aborted) {
          setOffline(true);
          const cached = await loadOfflineSnapshot();
          if (cached?.markets?.length === 3 && !signal.aborted) {
            setCachedAt(cached.savedAt);
          }
        }
      })
      .finally(() => {
        if (!signal.aborted) load(false);
      });
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    if (frame === base.frame) return;
    const c = new AbortController();
    fetch(`/api/markets?asset=${asset}&frame=${frame}`, { signal: c.signal })
      .then((r) => r.json())
      .then((v) => {
        if (!c.signal.aborted) setOther(v);
      })
      .catch(() => {
        if (!c.signal.aborted) setOther({ ...base, frame, bars: [] });
      });
    return () => c.abort();
  }, [asset, base, frame]);
  useEffect(() => {
    if (asset === "XAU") return;
    let i = 0;
    const c = new AbortController();
    const id = setInterval(async () => {
      const f = frames[i++];
      if (i === frames.length) clearInterval(id);
      if (f === 60 || document.hidden) return;
      try {
        const r = await fetch(
          `/api/markets?asset=${asset}&frame=${f}&analysis=1`,
          { signal: c.signal },
        );
        const data = await r.json();
        if (!c.signal.aborted)
          setMatrix((old) => ({ ...old, [asset + f]: data.analysis }));
      } catch {}
    }, 950);
    return () => {
      clearInterval(id);
      c.abort();
    };
  }, [asset, updated]);
  const chooseFrame = (f: number) => {
    localStorage.setItem("apexAsset", String(index));
    localStorage.setItem("apexFrame", String(f));
    setFrame(f);
  };
  const select = (i: number) => {
    localStorage.setItem("apexAsset", String(i));
    localStorage.setItem("apexFrame", String(i === 1 ? 1440 : 60));
    document.querySelectorAll(".card")[i]?.scrollIntoView({
      inline: "start",
      block: "nearest",
      behavior: "smooth",
    });
    setIndex(i);
    setFrame(i === 1 ? 1440 : 60);
    setOther(undefined);
    open("");
  };
  const lang = () => {
    english(!en);
    localStorage.setItem("lang", en ? "ar" : "en");
  };
  const theme = () => {
    setLight(!light);
    localStorage.setItem("theme", light ? "dark" : "light");
  };
  const fresh = (x: Market) =>
    !!x.q &&
    !offline &&
    now >= x.q.at - 5000 &&
    now - x.q.at < (x.asset === "XAU" ? 180000 : 90000);
  const connected = markets.some(fresh);
  const nav = [
    [t("الرئيسية", "Home"), LayoutDashboard, ""],
    [t("الأسواق", "Markets"), ChartNoAxesColumn, "markets"],
    [t("الرسم البياني", "Chart"), ChartCandlestick, "chart"],
    [t("الإشارات", "Signals"), Radio, "signals"],
    [t("المزيد", "More"), Ellipsis, "more"],
  ] as const;
  const titles: Record<string, string> = {
    ...Object.fromEntries(nav.map(([s, , k]) => [k, s])),
    ...Object.fromEntries(tools(t).map(([s], i) => [String(i), s])),
    details: t("تفاصيل التحليل", "Analysis details"),
  };
  const chart = (
    <Chart
      m={m}
      t={t}
      frame={frame}
      setFrame={chooseFrame}
      busy={busy}
      light={light}
    />
  );
  return (
    <div className={"app" + (light ? " light" : "")}>
      <header>
        <div className="wrap bar">
          <button className="brand" dir="ltr" onClick={() => open("")}>
            <i />
            APEX QUANT <b>PRO</b>
          </button>
          <nav>
            {nav.map(([s, I, k]) => (
              <button
                key={k}
                className={panel === k ? "selected" : ""}
                onClick={() => {
                  open(k);
                  if (!k) window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                <I />
                {s}
              </button>
            ))}
          </nav>
          <div className="actions">
            <button aria-label="Settings" onClick={() => open("7")}>
              <Settings2 />
            </button>
            <button
              className="bell"
              aria-label="Notifications"
              onClick={() => open("6")}
            >
              <Bell />
              <i />
            </button>
            <button onClick={lang}>
              <Globe2 />
              {en ? "عربي" : "EN"}
            </button>
            <time dir="ltr">
              <Clock3 />
              {new Date(now).toISOString().slice(11, 19)} <small>UTC</small>
            </time>
          </div>
        </div>
      </header>
      <main className="wrap">
        <div className="row heading">
          <h1>
            {t("نظرة عامة على السوق", "Market overview")}
            <small className={connected ? "green" : "gold"}>
              <i />
              {connected ? t("متصل", "Connected") : t("غير متصل", "Offline")}
            </small>
          </h1>
          <button
            className="muted"
            onClick={() => {
              load(true);
              update((x) => x + 1);
            }}
          >
            <RefreshCw className={loading ? "spin" : ""} />
            {t("آخر تحديث", "Updated")}{" "}
            <bdi>{new Date(updated).toISOString().slice(11, 19)}</bdi>
          </button>
        </div>
        <div className="cards">
          {markets.map((x, i) => {
            const d = Number(x.delta),
              Arrow = d < 0 ? ArrowDownRight : ArrowUpRight;
            return (
              <button
                className={"panel card " + (i === index ? "chosen" : "")}
                key={x.asset}
                onClick={() => select(i)}
              >
                <div className="asset">
                  <Coin i={i} />
                  <div>
                    <strong dir="ltr">{x.asset}/USD</strong>
                    <small>{names(t)[i]}</small>
                  </div>
                </div>
                <div className="price">
                  <bdi>
                    {i === 0 &&
                    flow?.last &&
                    Math.abs(now - flow.tradeAt) < 10000 &&
                    flow.tradeAt > (x.q?.at ?? 0)
                      ? fmt(flow.last)
                      : x.q
                        ? fmt(x.q.last, i === 2 ? 5 : 2)
                        : "—"}
                  </bdi>
                  <span className={color(d)} dir="ltr">
                    {x.delta !== null ? (
                      <>
                        <Arrow />
                        {d > 0 ? "+" : ""}
                        {x.delta}%
                      </>
                    ) : (
                      "—"
                    )}
                  </span>
                </div>
                <div className={"mini " + color(d)}>
                  <Spark m={x} />
                  <small>
                    {!fresh(x)
                      ? t("غير محدّث", "Stale")
                      : i === 1
                        ? t("آخر جلسة", "Last session")
                        : t("٢٤ ساعة", "24 hours")}
                  </small>
                </div>
              </button>
            );
          })}
        </div>
        <div className="grid">
          {chart}
          <section className="panel analysis">
            <div className="row">
              <h2>
                <Activity />
                {t("تحليل السوق", "Market analysis")}
              </h2>
              <button
                aria-label="Analysis details"
                onClick={() => open("details")}
              >
                <Info />
              </button>
            </div>
            <Gauge t={t} value={a?.rsi} />
            <div className="stats">
              <div className="row">
                <span>
                  <TrendingUp />
                  {t("الاتجاه العام", "Trend")}
                </span>
                <b className={color(a?.trend)}>
                  <Direction x={a?.trend} />
                  {trend(a?.trend, t)}
                </b>
              </div>
              <div className="row">
                <span>
                  <Waves />
                  {t("حالة السوق", "Market regime")}
                </span>
                <b>
                  {!a
                    ? "—"
                    : a.regime
                      ? trend(a.regime, t)
                      : t("عرضي", "Sideways")}
                </b>
              </div>
              <div className="row">
                <span>
                  <Activity />
                  {t("التذبذب", "Volatility")} (ATR)
                </span>
                <bdi>{a ? fmt(a.atrPct) + "%" : "—"}</bdi>
              </div>
              <div className="row">
                <span>
                  <ShieldCheck />
                  {t("مصدر البيانات", "Data source")}
                </span>
                <b className={fresh(m) ? "green" : "gold"}>
                  <i />
                  {index === 1 ? "Goldprice.dev" : m.source}
                </b>
              </div>
            </div>
            <button className="decision" onClick={() => open("signals")}>
              <Pause />
              {t("لا تداول حاليًا", "No trade")}
              <ChevronLeft />
            </button>
          </section>
          <section className="panel matrix">
            <div className="row">
              <h2>
                <Layers3 />
                {t("تحليل الأطر الزمنية", "Timeframe analysis")}
              </h2>
              <button onClick={() => open("details")} className="link">
                {t("التفاصيل", "Details")}
                <ChevronLeft />
              </button>
            </div>
            <div className="cells" dir="ltr">
              {frames.map((f, i) => {
                const r =
                  f === frame
                    ? a
                    : f === base.frame
                      ? analyze(base.bars, f)
                      : matrix[asset + f];
                return (
                  <button
                    key={f}
                    disabled={index === 1 && f !== 1440}
                    onClick={() => chooseFrame(f)}
                    className={f === frame ? "on" : ""}
                  >
                    <strong>{labels[i]}</strong>
                    <span className={r ? color(r.trend) : ""}>
                      <Direction x={r?.trend} />
                      {trend(r?.trend, t)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
          <section className="panel signals">
            <div className="row">
              <h2>
                <Radio />
                {t("إشارات التداول", "Trading signals")}
              </h2>
              <button className="link" onClick={() => open("signals")}>
                {t("عرض الكل", "View all")}
                <ChevronLeft />
              </button>
            </div>
            <div className="empty">
              <ScanLine />
              {t("لا توجد إشارات مؤهلة", "No qualified signals")}
            </div>
          </section>
        </div>
        {index === 0 && <Flow v={flow} now={now} t={t} />}
        <button className="warning" onClick={() => open("5")}>
          <TriangleAlert />
          {offline && cachedAt
            ? t(
                `غير متصل — آخر لقطة محفوظة محليًا ${new Date(cachedAt).toISOString().slice(11, 19)} UTC`,
                `Offline — cached snapshot from ${new Date(cachedAt).toISOString().slice(11, 19)} UTC`,
              )
            : t(
                "التقويم الاقتصادي غير متاح. مخاطر الأخبار غير معروفة.",
                "Calendar unavailable. News risk unknown.",
              )}
        </button>
        <footer>
          APEX QUANT PRO • v0.2.0　 |　
          <a
            href="https://www.tradingview.com/"
            target="_blank"
            rel="noreferrer"
          >
            TradingView Lightweight Charts™
          </a>
          　 |　
          <button onClick={() => open("9")}>
            {t("تنزيل المصدر", "Download source")}
          </button>
        </footer>
      </main>
      {panel && (
        <Drawer
          {...{
            panel,
            open,
            t,
            title: titles[panel],
            m,
            markets,
            chart,
            select,
            lang,
            theme,
            light,
            a,
            fresh,
            en,
          }}
        />
      )}
    </div>
  );
}
