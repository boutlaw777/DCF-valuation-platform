"use client";
import { useState } from "react";
import { fmt } from "@/lib/utils";
import type { DCFModel } from "@/types/model";
import { FinancialTerm } from "@/components/ui/FinancialTerm";
import { validateAssumptions, ratingIsTrustworthy } from "@/lib/assumptionValidation";
import { AssumptionWarnings } from "@/components/model/AssumptionWarnings";
import { FeatureHelp } from "@/components/ui/FeatureHelp";
import { ratingFromIVPS, upsidePct } from "@/lib/rating";

interface Props {
  model: DCFModel;
  baseIVPS: number;
  bearIVPS: number;
  bullIVPS: number;
}

export function DCFExecutiveSummary({ model, baseIVPS, bearIVPS, bullIVPS }: Props) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<{
    investmentView: string;
    recommendation: "BUY" | "SELL" | "HOLD";
    conviction: "High" | "Medium" | "Low";
    keyDrivers: string[];
    keyRisks: string[];
  } | null>(null);
  const [generated, setGenerated] = useState(false);

  const a = model.assumptions;
  const currentPrice = model.currentPrice ?? 0;
  const upside = upsidePct(baseIVPS, currentPrice);
  // Shared thresholds — see lib/rating.ts. HOLD is the neutral default when price is
  // unavailable, matching the previous behaviour.
  const rec = ratingFromIVPS(baseIVPS, currentPrice) ?? "HOLD";
  const recColors = { BUY: "bg-green-700", SELL: "bg-red-700", HOLD: "bg-amber-600" };
  const recBorder = { BUY: "border-green-700 text-green-700", SELL: "border-red-700 text-red-700", HOLD: "border-amber-600 text-amber-600" };
  const baseRevGrowth = a.revenueGrowthBase.reduce((s, v) => s + v, 0) / a.revenueGrowthBase.length;
  const hist = model.historicalPeriods;
  const latest = hist[0];

  // Validated at render from assumptions + filings, so models created before this
  // check existed are covered too.
  const warnings = validateAssumptions(a, hist);
  const showRating = ratingIsTrustworthy(warnings);

  async function generate() {
    setLoading(true);
    try {
      const res = await fetch("/api/ai-explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "executive_summary",
          ticker: model.ticker,
          companyName: model.companyName,
          sector: model.sector ?? "",
          industry: model.industry ?? "",
          currentPrice,
          baseIVPS, bearIVPS, bullIVPS,
          upside,
          recommendation: rec,
          wacc: a.waccBase,
          terminalGrowthRate: a.terminalGrowthRate,
          ebitMarginBase: a.ebitMarginBase,
          revenueGrowthAvg: baseRevGrowth,
          latestRevenue: latest ? latest.revenue / 1e6 : 0,
          latestEBITMargin: latest ? (latest.ebit / latest.revenue) * 100 : 0,
          projectionYears: a.projectionYears,
        }),
      });
      const json = await res.json() as { result?: typeof data; error?: string };
      if (json.result) { setData(json.result); setGenerated(true); }
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
    <AssumptionWarnings warnings={warnings} ungroundedFields={model.ungroundedFields} />
    <div className="border border-gray-200 rounded-xl overflow-hidden mb-0 shadow-sm">
      {/* Research note header */}
      <div className="bg-white px-6 pt-5 pb-4 border-b border-gray-200">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <p className="text-[10px] text-gray-400 uppercase tracking-widest font-semibold mb-1">BOE Analytics — Equity Research</p>
            <h2 className="text-lg font-bold text-gray-900">{model.companyName} ({model.ticker})</h2>
            <p className="text-sm text-gray-500 mt-0.5">{model.sector}{model.industry ? ` · ${model.industry}` : ""}</p>
          </div>
          <div className="flex items-center gap-3 flex-shrink-0">
            {showRating ? (
              <span className={`${recColors[rec as keyof typeof recColors]} text-white font-bold text-base px-5 py-2 rounded-lg`}>
                {rec}
              </span>
            ) : (
              /* A rating computed from assumptions that contradict the filings reads as
                 a conclusion when it is an artifact. Withhold it until reconciled. */
              <span
                className="border border-gray-300 bg-gray-100 text-gray-500 font-bold text-xs px-4 py-2 rounded-lg uppercase tracking-wider"
                title="Rating withheld: assumptions contradict reported financials"
              >
                Not Rated
              </span>
            )}
            <div className="text-right">
              <p className="text-[10px] text-gray-400 uppercase tracking-widest">Target (Base)</p>
              <p className="text-xl font-bold text-gray-900 font-mono">${fmt(baseIVPS, 2)}</p>
            </div>
            {currentPrice > 0 && (
              <div className="text-right">
                <p className="text-[10px] text-gray-400 uppercase tracking-widest">Current</p>
                <p className="text-xl font-bold text-gray-900 font-mono">${fmt(currentPrice, 2)}</p>
              </div>
            )}
            {upside !== null && (
              <div className={`text-right border-l pl-3 ${upside >= 0 ? "border-green-200" : "border-red-200"}`}>
                <p className="text-[10px] text-gray-400 uppercase tracking-widest">Upside</p>
                <p className={`text-xl font-bold font-mono ${upside >= 0 ? "text-green-700" : "text-red-700"}`}>
                  {upside >= 0 ? "+" : ""}{fmt(upside, 1)}%
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Quick stats row */}
        <div className="flex items-center gap-6 mt-4 pt-4 border-t border-gray-100 flex-wrap">
          {[
            { label: "Bear IVPS", value: `$${fmt(bearIVPS, 2)}`, color: "text-red-700" },
            { label: "Base IVPS", value: `$${fmt(baseIVPS, 2)}`, color: "text-[#1a3a5c]" },
            { label: "Bull IVPS", value: `$${fmt(bullIVPS, 2)}`, color: "text-green-700" },
            { label: "Base WACC", value: `${fmt(a.waccBase * 100, 1)}%`, color: "text-gray-700" },
            { label: "TGR", value: `${fmt(a.terminalGrowthRate * 100, 1)}%`, color: "text-gray-700" },
            { label: "EBIT Margin", value: `${fmt(a.ebitMarginBase * 100, 1)}%`, color: "text-gray-700" },
            { label: "Rev. Growth (Avg)", value: `${fmt(baseRevGrowth * 100, 1)}%`, color: "text-gray-700" },
          ].map(({ label, value, color }) => (
            <div key={label} className="text-center">
              <p className="text-[10px] text-gray-400 uppercase tracking-wide">
                <FinancialTerm term={label} className="text-gray-400" />
              </p>
              <p className={`text-sm font-bold font-mono ${color}`}>{value}</p>
            </div>
          ))}
          <div className="ml-auto">
            <button
              onClick={generate}
              disabled={loading || !showRating}
              title={showRating
                ? undefined
                : "Reconcile the flagged assumptions before generating an investment view"}
              className="flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#0f2744] text-white rounded-lg hover:bg-[#1a3a5c] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {loading ? (
                <>
                  <span className="w-3 h-3 border border-white border-t-transparent rounded-full animate-spin"></span>
                  Generating…
                </>
              ) : generated ? "Regenerate View" : "Generate Investment View"}
            </button>
          </div>
        </div>
      </div>

      {/* AI-generated investment view */}
      {data && (
        <div className="bg-gray-50 px-6 py-5">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Investment view text */}
            <div className="lg:col-span-2 space-y-4">
              <div>
                <p className="text-[10px] text-gray-400 uppercase tracking-widest font-semibold mb-2">Investment View</p>
                <p className="text-sm text-gray-800 leading-relaxed border-l-4 border-[#0f2744] pl-4">
                  {data.investmentView}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-[10px] text-gray-400 uppercase tracking-widest font-semibold mb-2">Key Drivers</p>
                  <ul className="space-y-1">
                    {data.keyDrivers.map((d, i) => (
                      <li key={i} className="flex items-start gap-2 text-sm text-gray-700">
                        <span className="text-green-600 mt-1 shrink-0 text-xs">▸</span>
                        <span>{d}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="text-[10px] text-gray-400 uppercase tracking-widest font-semibold mb-2">Key Risks</p>
                  <ul className="space-y-1">
                    {data.keyRisks.map((r, i) => (
                      <li key={i} className="flex items-start gap-2 text-sm text-gray-700">
                        <span className="text-red-500 mt-1 shrink-0 text-xs">▸</span>
                        <span>{r}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Recommendation panel */}
            <div className="bg-white rounded-xl border border-gray-200 p-5 flex flex-col items-center justify-center gap-3">
              <p className="text-[10px] text-gray-400 uppercase tracking-widest font-semibold">Recommendation</p>
              <span className={`${recColors[data.recommendation]} text-white font-bold text-2xl px-8 py-3 rounded-xl`}>
                {data.recommendation}
              </span>
              <div className="w-full space-y-2 mt-2">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-500">Target Price</span>
                  <span className="font-mono font-bold text-gray-900">${fmt(baseIVPS, 2)}</span>
                </div>
                {currentPrice > 0 && (
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">Current Price</span>
                    <span className="font-mono font-bold text-gray-900">${fmt(currentPrice, 2)}</span>
                  </div>
                )}
                {upside !== null && (
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">Implied Upside</span>
                    <span className={`font-mono font-bold ${upside >= 0 ? "text-green-700" : "text-red-700"}`}>
                      {upside >= 0 ? "+" : ""}{fmt(upside, 1)}%
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-xs pt-2 border-t border-gray-100">
                  <span className="text-gray-500">Conviction</span>
                  <span className={`font-bold text-xs px-2 py-0.5 rounded ${
                    data.conviction === "High" ? "bg-green-100 text-green-700" :
                    data.conviction === "Medium" ? "bg-amber-100 text-amber-700" :
                    "bg-red-100 text-red-700"
                  }`}>{data.conviction}</span>
                </div>
              </div>
              <p className="text-[10px] text-gray-400 text-center mt-1">BOE AI Engine · Internal use only</p>
            </div>
          </div>
        </div>
      )}

      {!data && !loading && (
        <div className="bg-gray-50 px-6 py-4">
          <p className="text-sm text-gray-400 text-center mb-3">
            Click <strong>Generate Investment View</strong> to produce an AI-powered research note summary for {model.ticker}.
          </p>
          <FeatureHelp title="What does Generate Investment View produce?">
            <p>
              It turns the finished model into the <strong>prose top-sheet of a research
              note</strong>: an investment view paragraph, a recommendation, a conviction level,
              key drivers, and key risks — written from this model&apos;s own numbers (bear/base/bull
              IVPS, upside vs price, WACC, margins, growth).
            </p>
            <p>
              <strong>Run it once the assumptions are settled.</strong> Earlier than that and you
              get prose you&apos;ll discard. Regenerating overwrites the previous view — save a model
              version first if you want to keep it.
            </p>
            <p>
              It <strong>describes</strong> the model, it does not validate it. If assumptions are
              wrong but not wrong enough to trip the confidence gate, the prose will confidently
              explain a wrong number. It is disabled entirely while a critical assumption warning
              is open.
            </p>
          </FeatureHelp>
        </div>
      )}

      {loading && (
        <div className="bg-gray-50 px-6 py-6 flex items-center justify-center gap-3">
          <div className="w-4 h-4 border-2 border-[#0f2744] border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-gray-500">BOE AI Engine generating investment view for {model.ticker}…</p>
        </div>
      )}
    </div>
    </>
  );
}
