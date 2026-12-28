"use client";
import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineSeries,
  LineStyle,
  UTCTimestamp,
} from "lightweight-charts";
import {
  ChartCandlestick,
  ChevronDown,
  Expand,
  Minimize,
  SlidersHorizontal,
  ChartNoAxesCombined,
  Minus,
} from "lucide-react";
import { Bar, frames, labels } from "@/engine/core";
import { ema, mean, sd } from "@/engine/analysis";
import type { Market } from "@/engine/providers";

export type T = (ar: string, en: string) => string;
export const fmt = (x: string | number, n = 2) =>
  Number(x).toLocaleString("en-US", {
    minimumFractionDigits: n,
    maximumFractionDigits: n,
  });

type DrawingRow = {
  id: string;
  price: string;
  label: string;
  color: string;
};

export default function Chart({
  m,
  t,
  light,
  frame,
  setFrame,
  busy,
}: {
  m: Market;
  t: T;
  light: boolean;
  frame: number;
  setFrame: (f: number) => void;
  busy: boolean;
}) {
  const el = useRef<HTMLDivElement>(null),
    [mode, setMode] = useState(0),
    [menu, setMenu] = useState(0),
    [full, setFull] = useState(false),
    [options, setOptions] = useState([true, true, true, false, false]),
    [hover, setHover] = useState<Bar>(),
    [drawings, setDrawings] = useState<DrawingRow[]>([]),
    [linePrice, setLinePrice] = useState(""),
    [lineLabel, setLineLabel] = useState(""),
    [drawErr, setDrawErr] = useState("");
  const n = m.asset === "EUR" ? 5 : 2;
  const bars = m.bars;

  useEffect(() => {
    const stored = localStorage.chart;
    if (stored) {
      try {
        const s = JSON.parse(stored);
        if (Array.isArray(s) && s.length >= 4) {
          queueMicrotask(() =>
            setOptions([
              Boolean(s[0]),
              Boolean(s[1]),
              Boolean(s[2]),
              Boolean(s[3]),
              Boolean(s[4]),
            ]),
          );
        }
      } catch {}
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFull(false);
        setMenu(0);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  useEffect(() => {
    const c = new AbortController();
    fetch(`/api/drawings?asset=${m.asset}&frame=${m.frame}`, {
      signal: c.signal,
    })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        if (!c.signal.aborted && Array.isArray(rows)) setDrawings(rows);
      })
      .catch(() => {});
    return () => c.abort();
  }, [m.asset, m.frame]);

  const view = useRef<{
    key: string;
    from: number;
    to: number;
    start: number;
  } | null>(null);

  useEffect(() => {
    if (!el.current || !bars.length) return;
    const grid = { color: light ? "#e8eef4" : "#1a273a" },
      up = "#14cfaa",
      down = "#fa596e";
    const chart = createChart(el.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: light ? "#465973" : "#92a3bb",
        fontFamily: "Inter Variable, sans-serif",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { horzLines: grid, vertLines: grid },
      timeScale: {
        timeVisible: m.frame < 1440,
        borderVisible: false,
        rightOffset: 5,
        barSpacing: 9,
      },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: {
          top: 0.1,
          bottom: options[2] && m.asset !== "XAU" ? 0.23 : 0.09,
        },
      },
      localization: { priceFormatter: (x: number) => fmt(x, n) },
    });
    const rows = bars.map((b) => ({
      time: b.time as UTCTimestamp,
      open: +b.open,
      close: +b.close,
      high: +b.high,
      low: +b.low,
      value: +b.close,
    }));
    const conf = {
      upColor: up,
      downColor: down,
      borderVisible: false,
      wickUpColor: up,
      wickDownColor: down,
      priceFormat: { type: "price" as const, precision: n, minMove: 10 ** -n },
      priceLineStyle: LineStyle.Dashed,
    };
    const series =
      mode === 0
        ? chart.addSeries(CandlestickSeries, conf)
        : mode === 1
          ? chart.addSeries(LineSeries, { ...conf, color: up })
          : mode === 2
            ? chart.addSeries(AreaSeries, {
                ...conf,
                lineColor: up,
                topColor: "#12d4ad55",
                bottomColor: "#12d4ad00",
              })
            : chart.addSeries(BarSeries, conf);
    series.setData(rows);

    [20, 50].forEach((len, i) => {
      if (!options[i]) return;
      const line = chart.addSeries(LineSeries, {
        color: i ? "#f4b659" : "#818cf8",
        lineWidth: 1,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
      });
      line.setData(
        ema(
          rows.map((r) => r.value),
          len,
        ).map((value, j) => ({ time: rows[j + len - 1].time, value })),
      );
    });

    // Optional Bollinger Bands (20, ±2 population SD)
    if (options[4] && rows.length >= 20) {
      const upperData = [];
      const lowerData = [];
      for (let i = 19; i < rows.length; i++) {
        const win = rows.slice(i - 19, i + 1).map((r) => r.value);
        const avg = mean(win);
        const s = sd(win);
        upperData.push({ time: rows[i].time, value: avg + 2 * s });
        lowerData.push({ time: rows[i].time, value: avg - 2 * s });
      }
      for (const data of [upperData, lowerData]) {
        const band = chart.addSeries(LineSeries, {
          color: "#38bdf899",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          lastValueVisible: false,
          priceLineVisible: false,
          crosshairMarkerVisible: false,
        });
        band.setData(data);
      }
    }

    if (options[2] && bars[0].volume !== null) {
      const vol = chart.addSeries(HistogramSeries, {
        priceScaleId: "vol",
        priceLineVisible: false,
        lastValueVisible: false,
        priceFormat: { type: "volume" },
      });
      vol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      vol.setData(
        rows.map((r, i) => ({
          time: r.time,
          value: Number(bars[i].volume),
          color: r.close >= r.open ? "#13cca878" : "#f5577178",
        })),
      );
    }

    if (options[3]) {
      const recent = rows.slice(-21, -1);
      if (recent.length)
        [
          Math.min(...recent.map((r) => r.low)),
          Math.max(...recent.map((r) => r.high)),
        ].forEach((priceVal, i) =>
          series.createPriceLine({
            price: priceVal,
            color: i ? down : up,
            lineWidth: 1,
            lineStyle: 2,
          }),
        );
    }

    // Persistent user-saved horizontal levels
    for (const d of drawings) {
      const p = Number(d.price);
      if (Number.isFinite(p) && p > 0) {
        series.createPriceLine({
          price: p,
          color: d.color || "#38bdf8",
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          title: d.label || fmt(p, n),
        });
      }
    }

    const key = m.asset + m.frame;
    const prior = view.current;
    if (prior?.key === key) {
      const shift =
        prior.to >= bars.length - 1
          ? 0
          : (bars[0].time - prior.start) / (60 * m.frame);
      chart.timeScale().setVisibleLogicalRange({
        from: prior.from - shift,
        to: prior.to - shift,
      });
    } else if (rows.length < 40) chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((e) =>
      setHover(bars.find((b) => b.time === e.time)),
    );
    return () => {
      const range = chart.timeScale().getVisibleLogicalRange();
      if (range) view.current = { key, start: bars[0].time, ...range };
      chart.remove();
    };
  }, [m.asset, m.frame, bars, n, light, mode, options, drawings]);

  const last = hover && bars.includes(hover) ? hover : bars.at(-1);
  const modes = [
    t("شموع", "Candles"),
    t("خطي", "Line"),
    t("مساحة", "Area"),
    t("أعمدة", "Bars"),
  ];

  async function addLine(e: React.FormEvent) {
    e.preventDefault();
    setDrawErr("");
    try {
      const res = await fetch("/api/drawings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          asset: m.asset,
          frame: m.frame,
          price: linePrice.trim(),
          label: lineLabel.trim(),
          color: "#38bdf8",
        }),
      });
      if (!res.ok) throw new Error();
      const row: DrawingRow = await res.json();
      setDrawings((old) => [row, ...old]);
      setLinePrice("");
      setLineLabel("");
    } catch {
      setDrawErr(
        t("تعذر حفظ الخط (راجع السعر أو قاعدة البيانات)", "Could not save level"),
      );
    }
  }

  async function removeLine(id: string) {
    try {
      const res = await fetch(`/api/drawings?id=${id}`, { method: "DELETE" });
      if (res.ok) setDrawings((old) => old.filter((d) => d.id !== id));
    } catch {}
  }

  return (
    <section className={"panel chart " + (full ? "full" : "")}>
      <div className="row chartHead">
        <h2>
          <ChartNoAxesCombined />
          {t("الرسم البياني", "Price chart")} <bdi>{m.asset}/USD</bdi>
        </h2>
        <div className="tools">
          <button
            aria-label="Drawings"
            onClick={() => setMenu(menu === 3 ? 0 : 3)}
          >
            <Minus />
            <span>{t("خطوط", "Levels")}</span>
          </button>
          <button
            aria-label="Indicators"
            onClick={() => setMenu(menu === 1 ? 0 : 1)}
          >
            <SlidersHorizontal />
            <span>{t("المؤشرات", "Indicators")}</span>
          </button>
          <button
            aria-label="Chart type"
            onClick={() => setMenu(menu === 2 ? 0 : 2)}
          >
            <ChartCandlestick />
            <ChevronDown size={14} />
          </button>
          <button aria-label="Fullscreen" onClick={() => setFull(!full)}>
            {full ? <Minimize /> : <Expand />}
          </button>
          {(menu === 1 || menu === 2) && (
            <div className="popover">
              {(menu === 1
                ? [
                    "EMA 20",
                    "EMA 50",
                    t("حجم التداول", "Volume"),
                    t("الدعم والمقاومة", "Support / resistance"),
                    t("بولينجر باندز 20", "Bollinger Bands 20"),
                  ]
                : modes
              ).map((s, i) => (
                <button
                  key={i}
                  className={
                    (menu === 1 ? options[i] : i === mode) ? "active" : ""
                  }
                  onClick={() => {
                    if (menu === 1) {
                      const v = options.map((x, k) => (i === k ? !x : x));
                      setOptions(v);
                      localStorage.setItem("chart", JSON.stringify(v));
                    } else setMode(i);
                    setMenu(0);
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
          {menu === 3 && (
            <div className="popover drawPopover">
              <form onSubmit={addLine}>
                <input
                  inputMode="decimal"
                  required
                  placeholder={t("السعر", "Price")}
                  value={linePrice}
                  onChange={(e) => setLinePrice(e.target.value)}
                />
                <input
                  maxLength={32}
                  placeholder={t("وصف (اختياري)", "Label (optional)")}
                  value={lineLabel}
                  onChange={(e) => setLineLabel(e.target.value)}
                />
                <button className="primary" type="submit">
                  {t("حفظ خط", "Save level")}
                </button>
              </form>
              {drawErr && <small className="red">{drawErr}</small>}
              {drawings.map((d) => (
                <div className="row" key={d.id}>
                  <small dir="ltr">
                    {d.label || t("مستوى", "Level")}: {fmt(d.price, n)}
                  </small>
                  <button
                    type="button"
                    className="red"
                    onClick={() => removeLine(d.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="row sub">
        <div className="frames" dir="ltr">
          {frames.map((f, i) => (
            <button
              disabled={m.asset === "XAU" && f !== 1440}
              className={frame === f ? "active" : ""}
              key={f}
              onClick={() => setFrame(f)}
            >
              {labels[i]}
            </button>
          ))}
        </div>
        <div className="legend" dir="ltr">
          {options[0] && <span>EMA 20</span>}
          {options[1] && <span>EMA 50</span>}
          {options[4] && <span>BB 20</span>}
          {drawings.length > 0 && (
            <span>
              {drawings.length} {t("خط", "lvl")}
            </span>
          )}
        </div>
      </div>
      <div className="canvas" dir="ltr" onPointerDown={() => setMenu(0)}>
        <div className="plot" ref={el} />
        {!bars.length || busy ? (
          <div className="notice">
            {busy
              ? t("تحميل الشموع…", "Loading…")
              : t("الشموع غير متاحة", "History unavailable")}
          </div>
        ) : (
          last && (
            <div className="ohlc">
              {(["open", "high", "low", "close"] as const).map((k) => (
                <span key={k}>
                  {k[0].toUpperCase()}{" "}
                  <b className={+last.close >= +last.open ? "green" : "red"}>
                    {fmt(last[k], n)}
                  </b>
                </span>
              ))}
            </div>
          )
        )}
      </div>
    </section>
  );
}
