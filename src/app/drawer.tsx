"use client";
import { useEffect, useState } from "react";
import { technical, structures } from "@/engine/context";
import {
  X,
  ChevronLeft,
  ShieldAlert,
  Download,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Lock,
} from "lucide-react";
import { size, frames, labels } from "@/engine/core";
import { portfolioRisk } from "@/engine/risk";
import type { Market } from "@/engine/providers";
import { evaluate, importHistory } from "@/engine/robustness";
import { STRATEGY_CATALOG, StrategyId } from "@/engine/strategies";
import type { SessionSnapshot } from "@/engine/sessions";
import { fmt, T } from "./chart";
import { Coin, tools, Analysis, trend } from "./dashboard";

type Report = ReturnType<typeof evaluate> & { asset: string; local?: boolean };
type Entry = {
  id: string;
  created: string;
  fill: {
    side: string;
    qty: string;
    price: string;
    fee: string;
    cash: string;
    pnl: string | null;
  };
};
type Diagnostics = {
  version: string;
  database: string;
  tables: Record<string, number> | null;
  openGaps: Array<{
    asset: string;
    intervalMinutes: number;
    gapStart: number;
    gapEnd: number;
    missingBars: number;
  }>;
  watermarks: Array<{
    provider: string;
    asset: string;
    lastTradeId: string;
    cumulativeDelta: string;
    tradeCount: number;
    reconnectCount: number;
  }>;
  latestRevisions: Array<{
    asset: string;
    intervalMinutes: number;
    startTime: number;
    revision: number;
    sourceEvent: string;
    close: string;
  }>;
  providers: Record<string, boolean>;
  sessions: SessionSnapshot;
  decisionGate: string;
};

type AlertRule = {
  id: string;
  asset: string;
  metric: string;
  threshold: string;
  enabled: boolean;
  createdAt: string;
};

function EquitySvg({ curve }: { curve: Array<{ time: number; equity: string }> }) {
  if (curve.length < 2) return null;
  const vals = curve.map((c) => Number(c.equity));
  const min = Math.min(...vals, 0);
  const max = Math.max(...vals, 0);
  const span = max - min || 1;
  const pts = vals
    .map(
      (v, i) =>
        `${((i * 280) / (vals.length - 1)).toFixed(1)},${(56 - ((v - min) * 48) / span).toFixed(1)}`,
    )
    .join(" ");
  const zeroY = (56 - ((0 - min) * 48) / span).toFixed(1);
  const stroke = vals[vals.length - 1] >= 0 ? "#14cfaa" : "#fa596e";
  return (
    <svg
      className="eqChart"
      viewBox="0 0 280 62"
      preserveAspectRatio="none"
      aria-label="Equity curve"
    >
      <line
        x1="0"
        y1={zeroY}
        x2="280"
        y2={zeroY}
        stroke="#64748b66"
        strokeDasharray="3 3"
      />
      <polyline points={pts} fill="none" stroke={stroke} strokeWidth="2" />
    </svg>
  );
}

function Risk({ t }: { t: T }) {
  const [tab, setTab] = useState<"size" | "portfolio">("size");
  const [answer, set] = useState("");
  const [portRes, setPortRes] = useState<ReturnType<
    typeof portfolioRisk
  > | null>(null);
  const [portErr, setPortErr] = useState("");

  return (
    <>
      <div className="segTabs">
        <button
          type="button"
          className={tab === "size" ? "active" : ""}
          onClick={() => setTab("size")}
        >
          {t("حجم الصفقة", "Position sizing")}
        </button>
        <button
          type="button"
          className={tab === "portfolio" ? "active" : ""}
          onClick={() => setTab("portfolio")}
        >
          {t("مخاطر المحفظة", "Portfolio risk")}
        </button>
      </div>

      {tab === "size" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            try {
              const r = size(
                Array.from(new FormData(e.currentTarget).values(), String),
              );
              set(
                `${t("الكمية", "Quantity")}: ${r.qty} · ${t("الخسارة المقدّرة", "Estimated loss")}: $${r.loss} / $${r.budget}`,
              );
            } catch {
              set(
                t(
                  "راجع المدخلات ودرجة السعر وحد المخاطرة (٢٪).",
                  "Check input, tick alignment and 2% cap.",
                ),
              );
            }
          }}
        >
          <p>
            {t(
              "محاكاة لعقد خطي بالدولار. أدخل مواصفات وسيطك الفعلية، بما فيها تكلفة الذهاب والعودة لكل عقد. لا تشمل فجوات السوق.",
              "Linear USD simulation. Supply actual broker terms and all round-trip costs per contract. Excludes gaps.",
            )}
          </p>
          {[
            t("حقوق الحساب ($)", "Equity ($)"),
            t("المخاطرة (%)", "Risk (%)"),
            t("سعر الدخول", "Entry price"),
            t("وقف الخسارة", "Stop loss"),
            t("درجة السعر", "Price tick"),
            t("وحدات لكل عقد", "Units per contract"),
            t("خطوة الكمية", "Quantity step"),
            t("تكلفة العقد ($)", "Cost per contract ($)"),
          ].map((v, i) => (
            <label className="row" key={v}>
              {v}
              <input
                required
                inputMode="decimal"
                name={String(i)}
                onChange={() => set("")}
              />
            </label>
          ))}
          <button className="primary">{t("حساب الحجم", "Calculate size")}</button>
          <p>{answer}</p>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPortErr("");
            setPortRes(null);
            const fd = new FormData(e.currentTarget);
            try {
              const btcRisk = String(fd.get("btcRisk") || "0").trim();
              const eurRisk = String(fd.get("eurRisk") || "0").trim();
              const xauRisk = String(fd.get("xauRisk") || "0").trim();
              const openPositions = [
                ...(Number(btcRisk) > 0
                  ? [{ asset: "BTC", riskAmountUsd: btcRisk, side: "LONG" as const }]
                  : []),
                ...(Number(eurRisk) > 0
                  ? [{ asset: "EUR", riskAmountUsd: eurRisk, side: "LONG" as const }]
                  : []),
                ...(Number(xauRisk) > 0
                  ? [{ asset: "XAU", riskAmountUsd: xauRisk, side: "LONG" as const }]
                  : []),
              ];
              setPortRes(
                portfolioRisk({
                  equity: String(fd.get("equity")),
                  peakEquity: String(fd.get("peak")),
                  dailyPnl: String(fd.get("daily")),
                  maxPortfolioRiskPct: String(fd.get("maxPort")),
                  maxDailyLossPct: String(fd.get("maxDaily")),
                  maxDrawdownPct: String(fd.get("maxDd")),
                  openPositions,
                }),
              );
            } catch {
              setPortErr(
                t("راجع القيم المدخلة وحدود الأمان.", "Invalid portfolio inputs."),
              );
            }
          }}
        >
          <p>
            {t(
              "فحص إجمالي المخاطرة المفتوحة وحد الخسارة اليومي وقاطع الدائرة للتراجع.",
              "Checks total open risk heat, daily loss cap, and drawdown circuit breaker.",
            )}
          </p>
          <label className="row">
            {t("حقوق الحساب ($)", "Equity ($)")}
            <input name="equity" inputMode="decimal" defaultValue="10000" required />
          </label>
          <label className="row">
            {t("أعلى قيمة للحساب ($)", "Peak equity ($)")}
            <input name="peak" inputMode="decimal" defaultValue="10500" required />
          </label>
          <label className="row">
            {t("ربح/خسارة اليوم ($)", "Daily P&L ($)")}
            <input name="daily" inputMode="decimal" defaultValue="-120" required />
          </label>
          <label className="row">
            {t("حد مخاطر المحفظة (%)", "Max portfolio risk (%)")}
            <input name="maxPort" inputMode="decimal" defaultValue="4" required />
          </label>
          <label className="row">
            {t("حد خسارة اليوم (%)", "Max daily loss (%)")}
            <input name="maxDaily" inputMode="decimal" defaultValue="3" required />
          </label>
          <label className="row">
            {t("حد التراجع (%)", "Max drawdown (%)")}
            <input name="maxDd" inputMode="decimal" defaultValue="10" required />
          </label>
          <label className="row">
            {t("مخاطرة BTC مفتوحة ($)", "Open BTC risk ($)")}
            <input name="btcRisk" inputMode="decimal" defaultValue="150" />
          </label>
          <label className="row">
            {t("مخاطرة EUR مفتوحة ($)", "Open EUR risk ($)")}
            <input name="eurRisk" inputMode="decimal" defaultValue="0" />
          </label>
          <label className="row">
            {t("مخاطرة XAU مفتوحة ($)", "Open XAU risk ($)")}
            <input name="xauRisk" inputMode="decimal" defaultValue="0" />
          </label>
          <button className="primary">
            {t("فحص مخاطر المحفظة", "Evaluate portfolio risk")}
          </button>
          {portErr && <p className="red">{portErr}</p>}
          {portRes && (
            <article>
              <strong
                className={
                  portRes.status === "WITHIN_LIMITS"
                    ? "green"
                    : portRes.status === "WARNING"
                      ? "gold"
                      : "red"
                }
              >
                {portRes.status}
              </strong>
              <p>
                {t("إجمالي المخاطرة", "Open heat")}: ${portRes.totalOpenRiskUsd} (
                {portRes.totalOpenRiskPct}% / {portRes.maxPortfolioRiskPct}%)
              </p>
              <p>
                {t("الرصيد المتاح للمخاطرة", "Remaining budget")}: $
                {portRes.remainingRiskBudgetUsd}
              </p>
              <p>
                {t("خسارة اليوم", "Daily loss")}: {portRes.dailyLossPct}% ·{" "}
                {t("التراجع", "Drawdown")}: {portRes.drawdownPct}%
              </p>
              {portRes.reasons.length > 0 && (
                <small dir="ltr">{portRes.reasons.join(" · ")}</small>
              )}
            </article>
          )}
        </form>
      )}
    </>
  );
}

function Results({ r, t }: { r: Report; t: T }) {
  return (
    <article>
      <strong dir="ltr">
        {r.asset}/USD · {labels[frames.indexOf(r.frame)]} · {r.costBps} bps
      </strong>
      <p>
        {r.strategy} · {r.count} {t("شمعة", "bars")}
        {r.stopAtrMult ? ` · SL ${r.stopAtrMult}×ATR` : ""}
        {r.targetAtrMult ? ` · TP ${r.targetAtrMult}×ATR` : ""}
      </p>
      <small dir="ltr">
        {new Date(r.from * 1000).toISOString().slice(0, 16)} →{" "}
        {new Date(r.to * 1000).toISOString().slice(0, 16)} UTC
      </small>
      <p>
        {t("صفقات مغلقة", "Closed trades")}: {r.trades.length} ·{" "}
        {t("رابحة", "Wins")}: {r.wins}
        {r.metrics?.winRatePct ? ` (${r.metrics.winRatePct}%)` : ""}
      </p>
      <p>
        {t("صافي الوحدة", "Net per unit")}: ${fmt(r.net, 5)} ·{" "}
        {t("أقصى تراجع محقق", "Realized max DD")}: ${fmt(r.drawdown, 5)}
      </p>
      {r.metrics && (
        <>
          <EquitySvg curve={r.metrics.equityCurve} />
          <div className="metricGrid" dir="ltr">
            <span>PF: {r.metrics.profitFactor ?? "—"}</span>
            <span>Exp: {r.metrics.expectancy ?? "—"}</span>
            <span>Sharpe: {r.metrics.sharpe ?? "—"}</span>
            <span>Sortino: {r.metrics.sortino ?? "—"}</span>
            <span>Recov: {r.metrics.recoveryFactor ?? "—"}</span>
            <span>Exposure: {r.metrics.exposurePct}%</span>
            <span>Max CL: {r.metrics.maxConsecutiveLosses}</span>
          </div>
        </>
      )}
      {r.openExcluded && (
        <p>{t("تم استبعاد المركز المفتوح.", "Open position excluded.")}</p>
      )}
      {r.local && (
        <p>{t("بيانات مستوردة محليًا غير موثّقة", "Local unverified import")}</p>
      )}
      {r.stress != null && (
        <p>
          {t("الصافي مع ضعف التكلفة", "Double cost net")}: ${r.stress}
        </p>
      )}
      {r.validation?.costSweep && r.validation.costSweep.length > 0 && (
        <details>
          <summary>{t("حساسية التكاليف", "Cost sensitivity sweep")}</summary>
          {r.validation.costSweep.map((p) => (
            <p dir="ltr" key={p.costBps}>
              {p.costBps} bps → Net ${fmt(p.net, 4)} · DD ${fmt(p.drawdown, 4)}
            </p>
          ))}
          {r.validation.breakevenCostBps !== null && (
            <small>
              {t("نقطة التعادل التقريبية", "Approx breakeven")}:{" "}
              {r.validation.breakevenCostBps} bps/side
            </small>
          )}
        </details>
      )}
      {r.validation?.walkForward && (
        <details>
          <summary>
            {t("التحقق المتقدم Walk-Forward", "Walk-Forward OOS")} (
            {r.validation.walkForward.verdict})
          </summary>
          <p>
            {t("نسبة النوافذ الرابحة", "Profitable windows")}:{" "}
            {r.validation.walkForward.profitableWindowPct}% ·{" "}
            {t("إجمالي OOS", "Total OOS")}: ${r.validation.walkForward.totalOosNet}
          </p>
          {r.validation.walkForward.windows.map((w) => (
            <p dir="ltr" key={w.window}>
              W{w.window} ({w.trades} trades) → ${fmt(w.net, 4)}
            </p>
          ))}
        </details>
      )}
      {r.bootstrap && (
        <p>
          Block bootstrap (300) · P5 / P50 / P95: {r.bootstrap.p05} /{" "}
          {r.bootstrap.median} / {r.bootstrap.p95} · DD95 {r.bootstrap.dd95}
        </p>
      )}
      <small>INSUFFICIENT_VALIDATION</small>
      <details>
        <summary>{t("سجل الصفقات", "Trade log")}</summary>
        {r.trades.map((x) => (
          <p dir="ltr" key={x.entered}>
            {new Date(x.entered * 1000).toISOString().slice(0, 16)} · {x.buy} →{" "}
            {x.sell} · ${x.net} [{x.exitReason}]
          </p>
        ))}
      </details>
    </article>
  );
}

function Research({
  t,
  history,
  m,
  defaultStrategy,
}: {
  t: T;
  history: boolean;
  m: Market;
  defaultStrategy?: StrategyId;
}) {
  const [rows, set] = useState<Report[] | null>(null),
    [error, fail] = useState(false),
    [running, run] = useState(false);

  useEffect(() => {
    if (history)
      fetch("/api/backtests")
        .then((r) => r.json())
        .then((r) => set(r.map((x: { report: Report }) => x.report)))
        .catch(() => fail(true));
  }, [history]);

  return (
    <>
      <p>
        {t(
          "بحث فقط • تنفيذ عند افتتاح الشمعة التالية بلا استباق للزمن. التكاليف لكل جانب تشمل السبريد والانزلاق والعمولة.",
          "Research only • Next-open fills with zero lookahead. Costs per side include spread, slippage and fees.",
        )}
      </p>
      {!history && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            run(true);
            fail(false);
            set(null);
            try {
              const strat = String(data.get("strategy")) as StrategyId;
              const slRaw = String(data.get("sl") || "").trim();
              const tpRaw = String(data.get("tp") || "").trim();
              const stopAtrMult = slRaw ? Number(slRaw) : null;
              const targetAtrMult = tpRaw ? Number(tpRaw) : null;
              const file = data.get("csv") as File;
              if (file?.size) {
                if (file.size > 150000) throw Error();
                const f = Number(data.get("frame"));
                set([
                  {
                    asset: String(data.get("asset")),
                    local: true,
                    ...evaluate(
                      importHistory(await file.text(), f),
                      f,
                      Number(data.get("cost")),
                      strat,
                      {
                        stopAtrMult,
                        targetAtrMult,
                        includeValidation: true,
                      },
                    ),
                  },
                ]);
                return;
              }
              const r = await fetch("/api/backtests", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  asset: data.get("asset"),
                  frame: Number(data.get("frame")),
                  cost: Number(data.get("cost")),
                  strategy: strat,
                  stopAtrMult,
                  targetAtrMult,
                  includeValidation: true,
                }),
              });
              if (!r.ok) throw Error();
              set([await r.json()]);
            } catch {
              fail(true);
            } finally {
              run(false);
            }
          }}
        >
          <label className="row">
            {t("الاستراتيجية", "Strategy")}
            <select
              name="strategy"
              defaultValue={defaultStrategy ?? "EMA20x50-v1"}
            >
              {STRATEGY_CATALOG.map((s) => (
                <option value={s.id} key={s.id}>
                  {t(s.nameAr, s.nameEn)}
                </option>
              ))}
            </select>
          </label>
          <label className="row">
            {t("الأصل", "Asset")}
            <select
              name="asset"
              defaultValue={m.asset === "XAU" ? "BTC" : m.asset}
            >
              <option>BTC</option>
              <option>EUR</option>
            </select>
          </label>
          <label className="row">
            {t("الإطار", "Timeframe")}
            <select name="frame" defaultValue={m.asset === "XAU" ? 60 : m.frame}>
              {frames.map((f, i) => (
                <option value={f} key={f}>
                  {labels[i]}
                </option>
              ))}
            </select>
          </label>
          <label className="row">
            {t("التكلفة (نقطة أساس)", "Cost (bps)")}
            <input
              name="cost"
              type="number"
              min="1"
              max="500"
              defaultValue="10"
              required
            />
          </label>
          <label className="row">
            {t("وقف خسارة × ATR (اختياري)", "Stop loss × ATR (opt)")}
            <input
              name="sl"
              type="number"
              step="0.5"
              min="0.5"
              max="10"
              placeholder="—"
            />
          </label>
          <label className="row">
            {t("هدف ربح × ATR (اختياري)", "Take profit × ATR (opt)")}
            <input
              name="tp"
              type="number"
              step="0.5"
              min="0.5"
              max="20"
              placeholder="—"
            />
          </label>
          <details>
            <summary>
              {t(
                "استيراد اختياري بدل Kraken",
                "Optional local CSV instead of Kraken",
              )}
            </summary>
            <p>
              {t(
                "١٠٠–٧٢١ شمعة مغلقة متتالية، الوقت بالثواني UTC. لا يُحفظ التقرير المحلي.",
                "100–721 contiguous closed bars, UTC seconds. Not saved.",
              )}
            </p>
            <small>time,open,high,low,close,volume</small>
            <input type="file" accept=".csv" name="csv" />
          </details>
          <button className="primary" disabled={running}>
            {running ? "…" : t("تشغيل الاختبار", "Run test")}
          </button>
        </form>
      )}
      {error ? (
        <p>
          {t(
            "تعذّر التحقق من البيانات أو حفظ النتائج.",
            "Data or storage unavailable.",
          )}
        </p>
      ) : rows?.length === 0 ? (
        <p>{t("لا توجد اختبارات محفوظة.", "No saved runs.")}</p>
      ) : (
        rows?.map((r, i) => <Results key={i} r={r} t={t} />)
      )}
    </>
  );
}

type JournalRow = {
  id: string;
  asset: string;
  intervalMinutes: number;
  decision: string;
  reasons: string[];
  evidenceHash: string;
  createdAt: string;
  setup: {
    strategy?: string;
    side?: string;
    entry?: string;
    stop?: string;
    target?: string;
    rr?: string;
    qty?: string | null;
    certified?: boolean;
    candidate?: boolean;
    researchOnly?: boolean;
    researchReason?: string | null;
    dsr?: number | null;
    certification?: {
      evaluated?: boolean;
      dsr?: number;
      mc?: number;
      folds?: number;
      sensPct?: number;
      ddPct?: number;
      isNetR?: number;
      oosNetR?: number;
      failed?: string[];
      note?: string;
      reason?: string;
    } | null;
    paperOnly?: boolean;
    management?: string | null;
    legacy?: boolean;
    netR?: number | null;
    grossR?: number | null;
    trades?: number;
    winRate?: number;
    profitFactor?: number | null;
    maxDrawdownR?: number | null;
    tStat?: number;
    oosNetR?: number | null;
    oosTrades?: number;
    costToRisk?: number;
    execution?: string;
    rule?: string;
  } | null;
};


type PaperRow = {
  asset: string;
  intervalMinutes: number;
  strategy: string;
  n: number;
  wins: number;
  avgR: number;
  lastOutcome: string | null;
  backtestNetR: number | null;
  backtestWinRate: number | null;
  backtestTrades: number | null;
  backtestOosNetR: number | null;
  candidate: boolean;
};

/** Live paper results next to the backtest, so drift shows up early. */
function PaperVsBacktest({ t }: { t: T }) {
  const [rows, setRows] = useState<PaperRow[] | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/paper-summary", { cache: "no-store" })
      .then((r) => r.json())
      .then((v: PaperRow[] | { rows: PaperRow[] }) => {
        if (!live) return;
        setRows(Array.isArray(v) ? v : (v.rows ?? []));
      })
      .catch(() => live && setRows([]));
    return () => {
      live = false;
    };
  }, []);
  if (!rows?.length) return null;
  return (
    <section>
      <h3>{t("الورقي مقابل الباكتيست", "Paper vs backtest")}</h3>
      <small dir="rtl">
        {t(
          "النتائج الورقية الحية بجانب أرقام الباكتيست لنفس الاستراتيجية والأصل والفريم.",
          "Live paper results next to the backtest for the same strategy, asset and frame.",
        )}
      </small>
      <div className="gateList">
        {rows.map((r) => {
          const paperWin = r.n ? Math.round((100 * r.wins) / r.n) : 0;
          const worse = r.backtestNetR !== null && r.n >= 5 && r.avgR < r.backtestNetR - 0.3;
          return (
            <div className="row metric" key={`${r.strategy}|${r.asset}|${r.intervalMinutes}`}>
              <span dir="ltr">
                {r.strategy} · {r.asset}/{r.intervalMinutes}m
              </span>
              <b dir="ltr" className={worse ? "red" : undefined}>
                {t("ورقي", "paper")}: {r.n} · {paperWin}% · {r.avgR}R
                {"  |  "}
                {t("باكتيست", "backtest")}: {r.backtestNetR ?? "—"}R · {r.backtestWinRate ?? "—"}%
              </b>
            </div>
          );
        })}
      </div>
      {rows.some((r) => r.backtestNetR !== null && r.n >= 5 && r.avgR < r.backtestNetR - 0.3) && (
        <small className="red" dir="rtl">
          {t(
            "في صفقة أو أكتر الأداء الورقي أسوأ بوضوح من الباكتيست — محتاج مراجعة.",
            "At least one setup is clearly underperforming its backtest — needs review.",
          )}
        </small>
      )}
    </section>
  );
}

function EngineSignals({ t }: { t: T }) {
  const [rows, setRows] = useState<JournalRow[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/journal", { cache: "no-store" })
        .then((r) => r.json())
        .then((v: JournalRow[] | { rows: JournalRow[] }) => {
          if (!live) return;
          const list = Array.isArray(v) ? v : (v.rows ?? []);
          setRows(list);
        })
        .catch(() => live && setRows([]));
    load();
    const id = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);
  const seen = new Set<string>();
  const latest = (rows ?? []).filter((r) => {
    if (!r.setup?.strategy) return false;
    const key = `${r.setup.strategy}|${r.asset}|${r.intervalMinutes}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const lastRun = rows?.[0]?.createdAt;
  return (
    <section>
      <h3>{t("توصيات المحرك (ورقي)", "Engine setups (paper)")}</h3>
      <small dir="ltr">
        {t("آخر تشغيل للمحرك", "Engine last ran")}: {lastRun ? new Date(lastRun).toISOString() : "—"}
        {" · "}
        {t("نسخة الواجهة", "build")}: {(process.env.NEXT_PUBLIC_BUILD_TIME ?? "—").slice(0, 16).replace("T", " ")}
      </small>
      {rows === null && <p>{t("بجيب التوصيات من المحرك…", "Loading setups from the engine…")}</p>}
      {rows !== null && latest.length === 0 && (
        <p className="gold">
          {t(
            "مفيش صفوف توصيات من المحرك دلوقتي. لو ده مش متوقع، المشكلة في قراءة الجورنال مش في المحرك.",
            "No setup rows came back from the engine. If that is unexpected, the journal read failed — not the engine.",
          )}
        </p>
      )}
      {latest.map((r) => {
        const s = r.setup;
        if (!s) return null;
        const net = typeof s.netR === "number" ? s.netR : null;
        return (
          <article key={r.id}>
            <h2>
              <ShieldAlert />
              {r.asset}/USD · {r.intervalMinutes}m ·{" "}
              {r.decision === "NO_TRADE" ? t("لا توصية", "no trade") : `${r.decision} · ${t("توصية ورقية", "paper setup")}`}
            </h2>
            <small dir="ltr">{s.strategy}</small>
            {r.decision === "NO_TRADE" && (s.side === "BUY" || s.side === "SELL") && (
              <small className="gold" dir="rtl">
                {t(
                  `مستويات مرجعية لاتجاه ${s.side} فقط — مش توصية. البوابة المانعة: ${(Array.isArray(r.reasons) && r.reasons.length ? r.reasons.join(" · ") : "بدون") as string}`,
                  `Reference levels for a ${s.side} only — not a recommendation. Blocking gate: ${(Array.isArray(r.reasons) && r.reasons.length ? r.reasons.join(" · ") : "none") as string}`,
                )}
              </small>
            )}
            <div className="gateList">
              <div className="row metric">
                <span>{t("الدخول", "Entry")}</span>
                <b dir="ltr">{s.entry}</b>
              </div>
              <div className="row metric">
                <span>{t("الوقف", "Stop")}</span>
                <b dir="ltr">{s.stop}</b>
              </div>
              <div className="row metric">
                <span>{t("الهدف", "Target")}</span>
                <b dir="ltr">{s.target}</b>
              </div>
              <div className="row metric">
                <span>{t("الصافي بعد التكلفة", "Net after costs")}</span>
                <b dir="ltr" className={net !== null && net > 0 ? "green" : "red"}>
                  {net === null ? "—" : `${net}R`}
                </b>
              </div>
              <div className="row metric">
                <span>{t("الخام", "Gross")}</span>
                <b dir="ltr">{typeof s.grossR === "number" ? `${s.grossR}R` : "—"}</b>
              </div>
              <div className="row metric">
                <span>{t("عدد الصفقات", "Trades")}</span>
                <b dir="ltr">{s.trades ?? 0}</b>
              </div>
              <div className="row metric">
                <span>{t("OOS صافي", "OOS net")}</span>
                <b dir="ltr">{typeof s.oosNetR === "number" ? `${s.oosNetR}R` : "—"}</b>
              </div>
              <div className="row metric">
                <span>{t("معامل الربح (PF)", "Profit factor")}</span>
                <b dir="ltr">{typeof s.profitFactor === "number" ? s.profitFactor : "—"}</b>
              </div>
              <div className="row metric">
                <span>{t("أقصى تراجع", "Max drawdown")}</span>
                <b dir="ltr">{typeof s.maxDrawdownR === "number" ? `${s.maxDrawdownR}R` : "—"}</b>
              </div>
              <div className="row metric">
                <span>{t("مخاطرة/مكافأة", "R:R")}</span>
                <b dir="ltr">{s.rr ?? "1:2"}</b>
              </div>
              <div className="row metric">
                <span>{t("مصدر الأرقام وفترتها", "Numbers source & period")}</span>
                <b dir="ltr">
                  {String((s as { source?: string }).source ?? "—")}
                  {(() => {
                    const period = (s as { period?: string }).period;
                    return period ? ` · ${period}` : "";
                  })()}
                </b>
              </div>
              <div className="row metric">
                <span>{t("إدارة الصفقة", "Trade management")}</span>
                <b dir="ltr">{s.management === "trail_1.5atr_after_1r" ? t("تتبّع 1.5×ATR بعد +1R", "trail 1.5xATR after +1R") : "—"}</b>
              </div>
              <div className="row metric">
                <span>{t("آخر تحديث", "Last update")}</span>
                <b dir="ltr">{new Date(r.createdAt).toISOString().slice(0, 16).replace("T", " ")}</b>
              </div>
              <div className="row metric">
                <span>{t("تكلفة/مخاطرة", "Cost / risk")}</span>
                <b dir="ltr">
                  {typeof s.costToRisk === "number" ? `${(s.costToRisk * 100).toFixed(1)}%` : "—"}
                  {typeof s.costToRisk === "number" ? ` (${t("الحد", "cap")} ${r.intervalMinutes >= 1440 ? "20%" : "15%"})` : ""}
                </b>
              </div>
              <div className="row metric">
                <span>{t("التنفيذ", "Execution")}</span>
                <b dir="ltr">{s.execution ?? "taker"}</b>
              </div>
            </div>
            <small className={s.certified ? "green" : "gold"} dir="rtl">
              {s.legacy
                ? t("قديمة — أرقام gross بدون تكلفة، غير معتمدة", "legacy — gross numbers with no costs, not certified")
                : s.certified
                  ? t("معتمد", "certified")
                  : s.candidate
                    ? t("مرشح — تحت المراقبة (موجب صافي في التدريب والاختبار، عينات صغيرة)", "candidate — under watch (net positive in-sample and out-of-sample, small sample)")
                    : typeof s.netR !== "number"
                      ? t("لا يوجد باكتيست لهذا الأصل/الفريم — مش توصية", "no backtest for this asset/frame — not a recommendation")
                      : t("غير معتمد — للعرض الورقي فقط", "not certified — paper review only")}
            </small>
            {s.researchOnly ? (
              <small className="gold" dir="rtl" style={{ display: "block", lineHeight: 1.7 }}>
                {t("متوقف — RESEARCH_ONLY: ", "stopped — RESEARCH_ONLY: ") +
                  (s.researchReason ?? t("مش متقاس على بيانات Exness الحقيقية", "not measured on real Exness data"))}
              </small>
            ) : null}
            {s.certification ? (
              <small className="gold" dir="rtl" style={{ display: "block", lineHeight: 1.7 }}>
                {s.certification.evaluated === false
                  ? t("معايير الاعتماد: مفيش دراسة متانة للسوق ده", "certification criteria: no robustness study for this market")
                  : t("معايير الاعتماد: ", "certification criteria: ") +
                    `DSR ${s.certification.dsr} ${(s.certification.dsr ?? 0) >= 0.6 ? "✓" : "✗"} · ` +
                    `MC ${s.certification.mc} ${(s.certification.mc ?? 0) >= 0.97 ? "✓" : "✗"} · ` +
                    `WF ${s.certification.folds}/5 ${(s.certification.folds ?? 0) >= 4 ? "✓" : "✗"} · ` +
                    (s.certification.sensPct === null || s.certification.sensPct === undefined
                      ? "SENS — ✗ · "
                      : `SENS ${s.certification.sensPct}% ${s.certification.sensPct >= 95 ? "✓" : "✗"} · `) +
                    `DD ${s.certification.ddPct}% ${(s.certification.ddPct ?? 99) <= 6 ? "✓" : "✗"} · ` +
                    `IS ${s.certification.isNetR}R / OOS ${s.certification.oosNetR}R` +
                    (s.certified
                      ? ""
                      : ` · ${t("السبب: ", "why: ")}${(s.certification.failed ?? []).join(" · ") || s.certification.reason || "—"}`)}
                <br />
                {t(
                  "الاعتماد معناه صالح لتوصيات ورقية بثقة إحصائية أعلى — مش ضمان ربح.",
                  "Certification means valid for paper recommendations with higher statistical confidence — not a profit guarantee.",
                )}
              </small>
            ) : null}
          </article>
        );
      })}
      <LiveScope t={t} />
      <PaperVsBacktest t={t} />
    </section>
  );
}

type LiveRow = {
  strategy: string; asset: string; frame: number; trades: number; netR: number;
  totalR: number | null; dsr: number | null; source: string | null; period: string | null;
  testedAt: string | null; certified: boolean;
  dsrTrials: number | null;
  dsrFamily: string | null;
  dsrWideScanRange: string | null;
  dsrWideScanNote: string | null;
  isOos: {
    series: string;
    split: { train: string; test: string };
    train: { trades: number; avgR: number; totalR: number; maxDD: number };
    test: { trades: number; avgR: number; totalR: number; maxDD: number };
  } | null;
};

/** The live engine is narrow on purpose: show exactly what may emit. */
function LiveScope({ t }: { t: T }) {
  const [data, set] = useState<{
    live: LiveRow[];
    stopped: number;
    note: string;
    dropped?: { strategy: string; asset: string; frame: number; trades: number; netR: number; totalR: number | null; dsr: number | null; reason: string | null }[];
  } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/live-scope", { cache: "no-store" })
      .then((r) => r.json())
      .then((v) => alive && set(v))
      .catch(() => alive && set(null));
    return () => {
      alive = false;
    };
  }, []);
  if (!data?.live?.length) return null;
  return (
    <div className="gateList" style={{ marginBottom: 12 }}>
      <small dir="rtl" style={{ display: "block", lineHeight: 1.7 }}>
        {t("المحرك الحي شغال على", "Live engine runs on")} {data.live.length}{" "}
        {t("استراتيجية بس — بيانات Exness حقيقية (2017-2026):", "strategies only — real Exness data (2017-2026):")}
      </small>
      {data.live.map((r) => (
        <div className="row metric" key={`${r.strategy}|${r.asset}|${r.frame}`}>
          <span dir="rtl">
            <b dir="ltr">{r.asset} {r.frame >= 1440 ? "1D" : `${r.frame}m`}</b> · {r.strategy}
            {r.certified ? " · " + t("معتمد", "certified") : ""}
          </span>
          <b dir="ltr">
            {r.trades} {t("صفقة", "trades")} · {r.netR}R/{t("صفقة", "trade")}
            {r.totalR !== null ? ` · ${r.totalR}R ${t("إجمالي", "total")}` : ""}
            {r.dsr !== null ? ` · DSR ${r.dsr}${r.dsrTrials ? ` (${r.dsrTrials} ${t("محاولة", "trials")})` : ""}` : ""}
          </b>
        </div>
      ))}
      {data.live.map((r) =>
        r.isOos ? (
          <small key={`isoos-${r.strategy}`} dir="rtl" style={{ display: "block", lineHeight: 1.7 }}>
            {`${r.asset} ${r.frame >= 1440 ? "1D" : r.frame + "m"} · ${r.strategy} — `}
            {t("تقسيم زمني (نفس المواصفة، نفس السلسلة): ", "time split (same spec, same series): ")}
            {t("تدريب", "train")}
            {` ${r.isOos.split.train}: ${r.isOos.train.trades} ${t("صفقة", "trades")} · ${r.isOos.train.avgR}R/${t("صفقة", "trade")} · ${r.isOos.train.totalR}R · ${t("أقصى تراجع", "maxDD")} ${r.isOos.train.maxDD}R`}
            {" | "}
            {t("اختبار", "test")}
            {` ${r.isOos.split.test}: ${r.isOos.test.trades} ${t("صفقة", "trades")} · ${r.isOos.test.avgR}R/${t("صفقة", "trade")} · ${r.isOos.test.totalR}R · ${t("أقصى تراجع", "maxDD")} ${r.isOos.test.maxDD}R`}
          </small>
        ) : null,
      )}
      {data.live.map((r) =>
        r.dsrFamily || r.dsrWideScanNote ? (
          <small key={`dsr-${r.strategy}`} dir="rtl" style={{ display: "block", lineHeight: 1.7 }}>
            {`${r.asset} ${r.frame >= 1440 ? "1D" : r.frame + "m"} · ${r.strategy} — `}
            {r.dsrFamily ? t(`عائلة الاختبار: ${r.dsrFamily} (${r.dsrTrials} محاولة). `, `trial family: ${r.dsrFamily} (${r.dsrTrials} trials). `) : ""}
            {r.dsrWideScanNote ? t(r.dsrWideScanNote, `if it had been discovered by a 358-symbol scan the number would be ${r.dsrWideScanRange}.`) : ""}
          </small>
        ) : null,
      )}
      {(data.dropped ?? []).map((r) => (
        <small key={`drop-${r.strategy}`} dir="rtl" style={{ display: "block", lineHeight: 1.7 }} className="red">
          {`${r.asset} ${r.frame >= 1440 ? "1D" : r.frame + "m"} · ${r.strategy} — `}
          {t("اتشال من المحرك الحي: ", "removed from the live engine: ")}
          {`${r.trades} ${t("صفقة", "trades")} · ${r.netR}R/${t("صفقة", "trade")}${r.totalR !== null ? ` · ${r.totalR}R` : ""}${r.dsr !== null ? ` · DSR ${r.dsr}` : ""}`}
          {r.reason ? ` — ${r.reason}` : ""}
        </small>
      ))}
      <small dir="rtl" style={{ display: "block", lineHeight: 1.7 }} className="gold">
        {data.stopped} {t("استراتيجية تانية متوقفة — RESEARCH_ONLY لحد ما تتعاد على نفس البيانات.", "other strategies are stopped — RESEARCH_ONLY until re-measured on the same data.")}
        {" "}
        {data.note}
      </small>
    </div>
  );
}

function Paper({ t }: { t: T }) {
  const [entries, set] = useState<Entry[]>(),
    [failed, fail] = useState(false),
    [reason, setReason] = useState(""),
    [busy, run] = useState(false);
  useEffect(() => {
    fetch("/api/paper")
      .then(async (r) => {
        if (!r.ok) {
          setReason((await r.json().catch(() => ({}))).error ?? "UNAVAILABLE");
          throw Error();
        }
        return r.json();
      })
      .then(set)
      .catch(() => fail(true));
  }, []);

  const last = entries?.[0];
  const holding = last?.fill.side === "BUY";
  const csv =
    "UTC,Side,BTC,Price,Fee,Cash,PnL\n" +
    (entries ?? [])
      .map((x) =>
        [x.created, x.fill.side, x.fill.qty, x.fill.price, x.fill.fee, x.fill.cash, x.fill.pnl].join(","),
      )
      .join("\n");

  return (
    <>
      <p>
        {t(
          "محاكاة يدوية فقط • BTC/USD على Kraken. مركز شراء واحد بلا رافعة. عمولة مفترضة ٠٫٤٪ لكل جانب. لا إغلاق تلقائي.",
          "Manual simulation only • Kraken BTC/USD. One unleveraged long. Assumed 0.4% fee per side. No automatic exits.",
        )}
      </p>
      {entries && (
        <>
          <h3>
            {t("الرصيد النقدي الافتراضي", "Virtual cash")}: ${fmt(last?.fill.cash ?? 10000)}
          </h3>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const qty = new FormData(e.currentTarget).get("qty");
              run(true);
              fail(false);
              try {
                const r = await fetch("/api/paper", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    qty,
                    side: holding ? "SELL" : "BUY",
                    previous: last?.id ?? null,
                  }),
                });
                if (!r.ok) throw (await r.json()).error;
                set(await r.json());
              } catch {
                fail(true);
              } finally {
                run(false);
              }
            }}
          >
            <label className="row">
              BTC
              <input
                name="qty"
                inputMode="decimal"
                required
                readOnly={holding}
                defaultValue={holding ? last.fill.qty : ""}
                key={last?.id ?? "new"}
              />
            </label>
            <button disabled={busy} className="primary">
              {busy ? "…" : holding ? t("إغلاق افتراضي", "Simulate close") : t("محاكاة شراء", "Simulate buy")}
            </button>
          </form>
        </>
      )}
      {failed && (
        <p className="red">
          {t(
            "لم يتم التنفيذ. راجع حد الكمية أو الرصيد أو حداثة بيانات السوق أو اتصال قاعدة البيانات.",
            "Rejected. Check size, cash, market freshness, or database availability.",
          )}{" "}
          {reason}
        </p>
      )}
      {last && (
        <a download="paper.csv" href={"data:text/csv;charset=utf-8," + encodeURIComponent(csv)}>
          CSV ↓
        </a>
      )}
      {entries?.map((x) => (
        <article dir="ltr" key={x.id}>
          {x.fill.side} {x.fill.qty} BTC @ {x.fill.price}
          <p>
            Fee ${x.fill.fee} · P&amp;L {x.fill.pnl ?? "—"}
          </p>
          <small>{x.created}</small>
        </article>
      ))}
    </>
  );
}

function CalendarPanel({ t }: { t: T }) {
  const [data, setData] = useState<{
    providerStatus: string;
    sessions: SessionSnapshot;
  } | null>(null);
  useEffect(() => {
    fetch("/api/calendar")
      .then((r) => r.json())
      .then(setData)
      .catch(() => {});
  }, []);
  return (
    <>
      <article>
        <h3>{t("التقويم الاقتصادي", "Macro calendar")}</h3>
        <p className="gold">
          {t(
            "لا يوجد مزوّد تقويم متصل حاليًا. ده مش معناه إن مفيش أحداث.",
            "No macro calendar provider connected. This does not mean zero news risk.",
          )}
        </p>
        <small dir="ltr">Status: {data?.providerStatus ?? "UNAVAILABLE"}</small>
      </article>
      {data?.sessions && (
        <article>
          <h3>{t("جلسات التداول العالمية (UTC)", "Global sessions (UTC)")}</h3>
          <p>
            {data.sessions.overlapLondonNy
              ? t("تداخل لندن/نيويورك نشط", "London / NY overlap ACTIVE")
              : t("لا يوجد تداخل لندن/نيويورك حاليًا", "No London / NY overlap")}
          </p>
          <p>
            {data.sessions.fxWeekendClosed
              ? t("سوق الفوركس في عطلة نهاية الأسبوع", "FX Weekend CLOSED")
              : t("سوق الفوركس مفتوح زمنيًا (العطلات غير معروفة)", "FX weekday window (holidays unknown)")}
          </p>
          {data.sessions.sessions.map((s) => (
            <div className="row metric" key={s.id}>
              <span>
                {t(s.labelAr, s.labelEn)} ({s.windowLocal})
              </span>
              <b className={s.open ? "green" : "mutedText"} dir="ltr">
                {s.localTime} · {s.open ? t("مفتوحة", "OPEN") : t("مغلقة", "CLOSED")}
              </b>
            </div>
          ))}
        </article>
      )}
    </>
  );
}

function AlertsPanel({
  t,
  markets,
  fresh,
  blocked,
}: {
  t: T;
  markets: Market[];
  fresh: (m: Market) => boolean;
  blocked: string;
}) {
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch("/api/alerts")
      .then((r) => r.json())
      .then((d) => setRules(d.rules ?? []))
      .catch(() => {});
  }, []);
  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr("");
    const fd = new FormData(e.currentTarget);
    try {
      const r = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          asset: fd.get("asset"),
          metric: fd.get("metric"),
          threshold: fd.get("threshold"),
        }),
      });
      if (!r.ok) throw Error();
      const row = await r.json();
      setRules((old) => [row, ...old]);
      e.currentTarget.reset();
    } catch {
      setErr(
        t(
          "تعذر حفظ التنبيه (تأكد من السعر واتصال قاعدة البيانات).",
          "Could not save alert rule.",
        ),
      );
    }
  }
  async function remove(id: string) {
    const r = await fetch(`/api/alerts?id=${id}`, { method: "DELETE" });
    if (r.ok) setRules((old) => old.filter((x) => x.id !== id));
  }
  return (
    <>
      <article>{blocked}</article>
      {markets
        .filter((x) => !fresh(x))
        .map((x) => (
          <article key={x.asset}>
            {x.asset} • {t("السعر غير محدّث", "Stale quote")}
          </article>
        ))}
      <form onSubmit={create}>
        <h3>{t("إضافة قاعدة تنبيه جديدة", "Add alert rule")}</h3>
        <label className="row">
          {t("الأصل", "Asset")}
          <select name="asset" defaultValue="BTC">
            <option>BTC</option>
            <option>XAU</option>
            <option>EUR</option>
          </select>
        </label>
        <label className="row">
          {t("الشرط", "Condition")}
          <select name="metric" defaultValue="price_above">
            <option value="price_above">{t("السعر أعلى من", "Price above")}</option>
            <option value="price_below">{t("السعر أقل من", "Price below")}</option>
            <option value="rsi_above">RSI ≥</option>
            <option value="rsi_below">RSI ≤</option>
            <option value="spread_bps_above">Spread bps ≥</option>
          </select>
        </label>
        <label className="row">
          {t("القيمة", "Threshold")}
          <input name="threshold" inputMode="decimal" required />
        </label>
        <button className="primary">{t("حفظ التنبيه", "Save alert")}</button>
        {err && <p className="red">{err}</p>}
      </form>
      {rules.map((r) => (
        <article className="row" key={r.id}>
          <small dir="ltr">
            {r.asset} · {r.metric} · {r.threshold}
          </small>
          <button type="button" className="red" onClick={() => remove(r.id)}>
            ×
          </button>
        </article>
      ))}
    </>
  );
}

function DiagnosticsPanel({
  t,
  markets,
  fresh,
  select,
}: {
  t: T;
  markets: Market[];
  fresh: (m: Market) => boolean;
  select: (i: number) => void;
}) {
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const [syncMsg, setSyncMsg] = useState("");
  const [syncing, setSyncing] = useState(false);

  const loadDiag = () =>
    fetch("/api/diagnostics")
      .then((r) => r.json())
      .then(setDiag)
      .catch(() => {});

  useEffect(() => {
    loadDiag();
  }, []);

  async function syncNow(asset: "BTC" | "XAU" | "EUR", frame: number) {
    setSyncing(true);
    setSyncMsg("");
    try {
      const r = await fetch("/api/revisions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset, frame }),
      });
      const j = await r.json();
      if (!r.ok) {
        setSyncMsg(`${asset}: ${j.error ?? "FAILED"}`);
      } else {
        setSyncMsg(
          `${asset}/${frame}: +${j.inserted} new, ${j.corrections} rev, ${j.unchanged} same, ${j.rollbacksRejected} rejected`,
        );
        loadDiag();
      }
    } catch {
      setSyncMsg("SYNC_FAILED");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <>
      <article>
        <h3>{t("حالة النظام وقاعدة البيانات", "System & Database Status")}</h3>
        <div className="row metric">
          <span>Database</span>
          <b className={diag?.database === "CONNECTED" ? "green" : "gold"}>
            {diag?.database ?? "…"}
          </b>
        </div>
        <div className="row metric">
          <span>Version</span>
          <b dir="ltr">{diag?.version ?? "0.2.0"}</b>
        </div>
        <div className="row metric">
          <span>Decision Gate</span>
          <b className="gold">{diag?.decisionGate ?? "NO_TRADE"}</b>
        </div>
        {diag?.tables && (
          <div className="metricGrid" dir="ltr">
            {Object.entries(diag.tables).map(([k, v]) => (
              <span key={k}>
                {k}: {v}
              </span>
            ))}
          </div>
        )}
        <div className="syncRow">
          <button
            type="button"
            className="primary"
            disabled={syncing}
            onClick={() => syncNow("BTC", 60)}
          >
            <RefreshCw size={14} className={syncing ? "spin" : ""} />
            {t("مزامنة شموع BTC", "Sync BTC candles")}
          </button>
        </div>
        {syncMsg && <small dir="ltr">{syncMsg}</small>}
      </article>

      {diag && diag.openGaps.length > 0 && (
        <article>
          <h3 className="red">{t("فواصل بيانات مفتوحة", "Open feed gaps")}</h3>
          {diag.openGaps.map((g, i) => (
            <small dir="ltr" key={i}>
              {g.asset}/{g.intervalMinutes}m · {g.missingBars} missing bar(s)
            </small>
          ))}
        </article>
      )}

      {diag && diag.latestRevisions.length > 0 && (
        <details>
          <summary>
            {t("أحدث مراجعات الشموع المحفوظة", "Latest candle revisions")} (
            {diag.latestRevisions.length})
          </summary>
          {diag.latestRevisions.map((r, i) => (
            <p dir="ltr" key={i}>
              {r.asset}/{r.intervalMinutes}m · rev#{r.revision} · close {r.close}{" "}
              [{r.sourceEvent}]
            </p>
          ))}
        </details>
      )}

      {markets.map((x, i) => (
        <article key={i}>
          <button onClick={() => select(i)}>
            <Coin i={i} />
            <strong>{x.asset}/USD</strong> {x.q?.last ?? "—"}
            <ChevronLeft />
          </button>
          <p>
            {x.source} · {fresh(x) ? "REST_ONLY" : "STALE / UNAVAILABLE"} ·{" "}
            {x.q ? new Date(x.q.at).toISOString() : "—"}
          </p>
          <p dir="ltr">
            Bid {x.q?.book?.bid ?? "—"} · Ask {x.q?.book?.ask ?? "—"}
            <br />
            Spread {x.q?.book?.spread ?? "—"} · {x.q?.book?.bps ?? "—"} bps
          </p>
          <small>
            {x.bars.length} {t("شمعة", "bars")} · {t("فواصل", "Gaps")}:{" "}
            {x.gaps ?? "—"} · Hash: {x.evidenceHash}
          </small>
        </article>
      ))}
    </>
  );
}

type Props = {
  t: T;
  panel: string;
  open: (v: string) => void;
  title: string;
  markets: Market[];
  m: Market;
  chart: React.ReactNode;
  select: (i: number) => void;
  theme: () => void;
  lang: () => void;
  light: boolean;
  en: boolean;
  a: Analysis;
  fresh: (m: Market) => boolean;
};

export default function Drawer({
  panel,
  open,
  t,
  title,
  markets,
  m,
  chart,
  select,
  theme,
  lang,
  light,
  a,
  fresh,
}: Props) {
  const [selectedStrat, setSelectedStrat] = useState<StrategyId>("EMA20x50-v1");

  useEffect(() => {
    function esc(e: KeyboardEvent) {
      if (e.key === "Escape") open("");
    }
    document.addEventListener("keydown", esc);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", esc);
      document.body.style.overflow = "";
    };
  }, [open]);

  const confirmed =
    panel === "details" && a
      ? m.bars.filter((b) => b.confirmed).slice(-a.count)
      : [];
  const blocked = t(
    "مخاطر الأخبار غير معروفة. لا توجد استراتيجية اجتازت التحقق خارج العينة والتداول الورقي.",
    "Event risk unknown. No strategy has passed both out-of-sample and paper validation.",
  );

  return (
    <div className="overlay" onClick={() => open("")}>
      <aside
        role="dialog"
        aria-label={title}
        className={panel === "chart" ? "big" : ""}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row">
          <h2>{title}</h2>
          <button aria-label="Close" onClick={() => open("")}>
            <X />
          </button>
        </div>

        {panel === "more" &&
          tools(t).map(([s, I], i) => (
            <button className="item" key={i} onClick={() => open(String(i))}>
              <I />
              {s}
              <ChevronLeft />
            </button>
          ))}

        {panel === "chart" && chart}

        {panel === "markets" &&
          markets.map((x, i) => (
            <article key={i}>
              <button onClick={() => select(i)}>
                <Coin i={i} />
                <strong>{x.asset}/USD</strong> {x.q?.last ?? "—"}
                <ChevronLeft />
              </button>
              <p>
                {x.source} · {fresh(x) ? "REST_ONLY" : "STALE / UNAVAILABLE"} ·{" "}
                {x.q ? new Date(x.q.at).toISOString() : "—"}
              </p>
              <p dir="ltr">
                Bid {x.q?.book?.bid ?? "—"} · Ask {x.q?.book?.ask ?? "—"}
                <br />
                Spread {x.q?.book?.spread ?? "—"} · {x.q?.book?.bps ?? "—"} bps
              </p>
              <small>
                {x.bars.length} {t("شمعة", "bars")} · {t("فواصل", "Gaps")}:{" "}
                {x.gaps ?? "—"}
              </small>
            </article>
          ))}

        {panel === "8" && (
          <DiagnosticsPanel
            t={t}
            markets={markets}
            fresh={fresh}
            select={select}
          />
        )}

        {panel === "details" && (
          <>
            <article>
              <h3>
                {m.asset}/USD · {labels[frames.indexOf(m.frame)]}
              </h3>
              {a ? (
                <>
                  <p>
                    {trend(a.trend, t)} · {a.count}{" "}
                    {t("شمعة مؤكدة", "confirmed candles")}
                  </p>
                  <small>{new Date(a.asOf * 1000).toISOString()}</small>
                  {Object.entries({
                    RSI: a.rsi,
                    ATR: a.atr,
                    "EMA 20": a.fast,
                    "EMA 50": a.slow,
                    MACD: a.macd,
                    "MACD signal": a.signal,
                    "SMA 20": a.avg,
                    "Bollinger +": a.upper,
                    "Bollinger −": a.lower,
                    "Z-score": a.z,
                    Stochastic: a.stoch,
                    "ROC %": a.roc,
                    OBV: a.obv,
                    [t("الدعم", "Support")]: a.low,
                    [t("المقاومة", "Resistance")]: a.high,
                  }).map(([k, v]) => (
                    <div className="row metric" key={k}>
                      {k}
                      <bdi>
                        {v === null ? "—" : fmt(v, m.asset === "EUR" ? 6 : 2)}
                      </bdi>
                    </div>
                  ))}
                  <p>
                    {a.structure} · {a.pattern}
                  </p>
                  <details>
                    <summary>
                      {t(
                        "مؤشرات إضافية وإحصائيات",
                        "More indicators and statistics",
                      )}
                    </summary>
                    {confirmed.length < 90
                      ? "—"
                      : Object.entries(technical(confirmed) ?? {}).map(
                          ([k, x]) => (
                            <div key={k} className="row metric" dir="ltr">
                              {k}
                              <b>{x === null ? "—" : fmt(x, 6)}</b>
                            </div>
                          ),
                        )}
                  </details>
                  <details>
                    <summary>
                      {t(
                        "آخر أحداث الهيكل والفجوات • وقت الاكتشاف",
                        "Latest swings & gaps • detection time",
                      )}
                    </summary>
                    {structures(confirmed, m.frame, m.asset)
                      .slice(-12)
                      .reverse()
                      .map((e) => (
                        <p dir="ltr" key={e.id}>
                          {e.kind} · {e.lower}
                          {e.upper !== e.lower ? " – " + e.upper : ""}
                          <br />
                          <small>
                            {new Date(e.detected * 1000).toISOString()}
                          </small>
                        </p>
                      ))}
                  </details>
                </>
              ) : (
                <p>
                  {t(
                    "نحتاج ٥٠ شمعة مقفولة متصلة.",
                    "Need 50 contiguous closed bars.",
                  )}
                </p>
              )}
            </article>
            <p>{blocked}</p>
          </>
        )}

        {panel === "signals" && (
          <>
            <EngineSignals t={t} />
            <p>
              {t(
                "بوابة القرار تعمل بنظام الإغلاق الآمن (Fail-Closed): التوصية متطلعش غير لما كل البوابات تعدّي.",
                "Fail-closed decision gate: a setup is emitted only when every gate passes.",
              )}
            </p>
            {markets.map((x) => (
              <article key={x.asset}>
                <h2>
                  <ShieldAlert />
                  {x.asset}/USD · {x.decision ?? "NO_TRADE"}
                </h2>
                <small dir="ltr">Evidence hash: {x.evidenceHash}</small>
                <div className="gateList">
                  {x.gates.map((g) => (
                    <div className="row metric" key={g.id}>
                      <span className="gateLabel" dir="ltr">
                        {g.status === "PASS" ? (
                          <CheckCircle2 size={14} className="green" />
                        ) : g.status === "FAIL" ? (
                          <XCircle size={14} className="red" />
                        ) : (
                          <Lock size={14} className="gold" />
                        )}
                        {g.id}
                      </span>
                      <b
                        className={
                          g.status === "PASS"
                            ? "green"
                            : g.status === "FAIL"
                              ? "red"
                              : "gold"
                        }
                      >
                        {g.status}
                      </b>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </>
        )}

        {panel === "0" && (
          <>
            {STRATEGY_CATALOG.map((s) => (
              <article key={s.id}>
                <strong dir="ltr">
                  {s.id} • {s.status}
                </strong>
                <p>{t(s.nameAr, s.nameEn)}</p>
                <small>{t(s.descriptionAr, s.descriptionEn)}</small>
                <div className="syncRow">
                  <button
                    className="primary"
                    onClick={() => {
                      setSelectedStrat(s.id);
                      open("2");
                    }}
                  >
                    {t("اختبار الاستراتيجية", "Test strategy")}
                  </button>
                </div>
              </article>
            ))}
          </>
        )}

        {panel === "1" && <Risk t={t} />}
        {(panel === "2" || panel === "3") && (
          <Research
            t={t}
            m={m}
            history={panel === "3"}
            defaultStrategy={selectedStrat}
          />
        )}
        {panel === "4" && <Paper t={t} />}
        {panel === "5" && <CalendarPanel t={t} />}
        {panel === "6" && (
          <AlertsPanel
            t={t}
            markets={markets}
            fresh={fresh}
            blocked={blocked}
          />
        )}

        {panel === "7" && (
          <>
            <button className="item" onClick={theme}>
              {light
                ? t("الوضع الداكن", "Dark mode")
                : t("الوضع الفاتح", "Light mode")}
            </button>
            <button className="item" onClick={lang}>
              English / العربية
            </button>
            <button className="item" onClick={() => open("9")}>
              {t("التثبيت والتنزيل", "Install & download")}
            </button>
          </>
        )}

        {panel === "9" && (
          <>
            <p>
              {t(
                "افتح الرابط الآمن في Chrome على أندرويد، ثم القائمة ⋮ ← إضافة إلى الشاشة الرئيسية ← تثبيت.",
                "In Android Chrome open the secure site, then ⋮ → Add to home screen → Install.",
              )}
            </p>
            <a
              className="primary"
              href="/releases/APEX_QUANT_PRO_FINAL_SOURCE.zip"
              download
            >
              <Download />
              {t("تنزيل المصدر", "Download source")} v0.2.0
            </a>
            <a href="/releases/APEX_QUANT_PRO_FINAL_SHA256SUMS.txt">SHA256</a>
          </>
        )}
      </aside>
    </div>
  );
}
