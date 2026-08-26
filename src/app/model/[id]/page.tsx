"use client";
import { useEffect, useState, useCallback } from "react";
import { useParams } from "next/navigation";
import { AssumptionsPanel } from "@/components/model/AssumptionsPanel";
import { DCFOutput } from "@/components/model/DCFOutput";
import { ScenarioSelector } from "@/components/model/ScenarioSelector";
import { Button } from "@/components/ui/Button";
import Link from "next/link";
import type { DCFModel, DCFAssumptions, AssumptionSource, FinancialPeriod, Scenario } from "@/types/model";
import { ValuationComps } from "@/components/model/ValuationComps";
import { MDInterview } from "@/components/model/MDInterview";
import { InvestmentMemo } from "@/components/model/InvestmentMemo";
import { QCReview } from "@/components/model/QCReview";
import { FormulaTrace } from "@/components/model/FormulaTrace";
import { FinancialsTab } from "@/components/model/FinancialsTab";
import { AnalystCopilot } from "@/components/model/AnalystCopilot";
import { DCFExecutiveSummary } from "@/components/model/DCFExecutiveSummary";
import { ChartsTab } from "@/components/model/ChartsTab";
import { VersionHistory } from "@/components/model/VersionHistory";
import { FinancialTerm } from "@/components/ui/FinancialTerm";
import { RatingDriftAlert } from "@/components/model/RatingDriftAlert";
import { detectRatingDrift, isMaterialMove, ratingFromIVPS } from "@/lib/rating";
import { ivpsOf, scenarioIVPS } from "@/lib/valuation";

export default function ModelPage() {
  const { id } = useParams<{ id: string }>();
  const [model, setModel] = useState<DCFModel | null>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [activeTab, setActiveTab] = useState<"output" | "assumptions" | "financials" | "comps" | "charts" | "versions" | "interview" | "memo" | "qc" | "trace">("output");
  const [prevAssumptions, setPrevAssumptions] = useState<string | null>(null);
  // Latest saved version, used to flag a rating move since the last refresh.
  const [lastVersion, setLastVersion] = useState<{ versionNum: number; baseIVPS: number | null } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] =
    useState<{ tone: "ok" | "warn" | "error"; lines: string[] } | null>(null);

  useEffect(() => {
    fetch(`/api/model?id=${id}`).then((r) => r.json()).then((data) => {
      if (data.modelData) {
        const m = JSON.parse(data.modelData) as DCFModel;
        m.id = data.id;
        // Drop unreported fiscal years (FMP can return an empty upcoming FY row)
        m.historicalPeriods = m.historicalPeriods.filter((p) => p.revenue > 0);
        setModel(m);
        setPrevAssumptions(JSON.stringify(m.assumptions));
      }
    });
  }, [id]);

  useEffect(() => {
    fetch(`/api/versions?modelId=${id}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((vs: Array<{ versionNum: number; baseIVPS: number | null }>) => {
        // Versions come back newest first.
        if (Array.isArray(vs) && vs.length > 0) setLastVersion(vs[0]);
      })
      .catch(() => { /* drift badge is advisory */ });
  }, [id]);

  const handleAssumptionsUpdate = useCallback((a: DCFAssumptions, s: AssumptionSource[], narrative?: string) => {
    setModel((prev) => prev ? {
      ...prev,
      assumptions: a,
      assumptionSources: s,
      ...(narrative !== undefined ? { aiNarrative: narrative } : {}),
    } : prev);
  }, []);

  const handleScenarioChange = useCallback((s: Scenario) => {
    setModel((prev) => prev ? { ...prev, activeScenario: s } : prev);
  }, []);

  // One DCF for the whole app (lib/valuation -> lib/projection). This page used to
  // run its own copy that omitted the working-capital change, so the header price,
  // the rating and the Excel export disagreed with the Financials tab on the same
  // model - by up to ~40% on a working-capital heavy name.
  const { bear: bearIVPS, base: baseIVPS, bull: bullIVPS } =
    model ? scenarioIVPS(model) : { bear: null, base: null, bull: null };

  async function save() {
    if (!model) return;
    setSaving(true);

    // Diff assumptions vs last saved state for audit trail
    if (prevAssumptions) {
      const prev = JSON.parse(prevAssumptions) as Record<string, unknown>;
      const curr = model.assumptions as unknown as Record<string, unknown>;
      const changed = Object.keys(curr).filter(
        (k) => JSON.stringify(prev[k]) !== JSON.stringify(curr[k])
      );
      if (changed.length > 0) {
        await fetch("/api/audit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            modelId: model.id,
            changes: changed.map((k) => ({
              field: k,
              oldValue: String(prev[k] ?? ""),
              newValue: String(curr[k] ?? ""),
            })),
          }),
        });
      }
    }

    await fetch("/api/model", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(model),
    });

    setPrevAssumptions(JSON.stringify(model.assumptions));
    setSaving(false);
  }

  /**
   * Refresh this model's reported inputs from the data feed.
   *
   * Deliberately narrow: it replaces the *facts* - market price, reported periods,
   * net debt, share count - and touches no analyst assumption. A refresh exists to
   * re-score an existing view against new information, not to regenerate the view.
   *
   * A version is snapshotted first, and the refresh aborts if that snapshot fails.
   * The snapshot is what the rating-drift alert compares against; without one, a
   * refresh would overwrite the only record of what this model concluded before,
   * and the alert would have nothing to fire on.
   */
  async function refreshFromFilings() {
    if (!model) return;
    setRefreshing(true);
    setRefreshNotice(null);

    try {
      const snapshot = await fetch("/api/versions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modelId: model.id,
          label: `Auto-snapshot before refresh — ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`,
          modelData: JSON.stringify(model),
          baseIVPS: baseIVPS ?? undefined,
          bearIVPS: bearIVPS ?? undefined,
          bullIVPS: bullIVPS ?? undefined,
        }),
      }).then((r) => (r.ok ? r.json() : null)) as { versionNum: number; baseIVPS: number | null } | null;

      if (!snapshot) {
        setRefreshNotice({
          tone: "error",
          lines: ["Could not snapshot the current model, so the refresh was stopped. Nothing has changed."],
        });
        return;
      }

      const fin = await fetch(`/api/financials?action=load&ticker=${model.ticker}`)
        .then((r) => r.json()) as Record<string, unknown>;
      if (fin.error) {
        setRefreshNotice({
          tone: "error",
          lines: [`Could not reload financials: ${String(fin.error)}. The model is unchanged.`],
        });
        return;
      }

      // Drop unreported fiscal years, same as the build path.
      const periods = (fin.periods as FinancialPeriod[] | undefined ?? []).filter((p) => p.revenue > 0);
      if (periods.length === 0) {
        setRefreshNotice({
          tone: "error",
          lines: [`The feed returned no reported financials for ${model.ticker}. The model is unchanged.`],
        });
        return;
      }

      const profile = fin.profile as Record<string, unknown> | undefined;
      // A missing netDebt would divide to NaN and take the whole valuation with it.
      const feedNetDebt = (fin.netDebt as number | undefined ?? NaN) / 1e6;
      const priorPrice = model.currentPrice ?? 0;
      const newPrice = (profile?.price as number) ?? priorPrice;
      const priorBaseYear = model.historicalPeriods[0]?.year;
      const newBaseYear = periods[0].year;

      const refreshed: DCFModel = {
        ...model,
        currentPrice: newPrice,
        historicalPeriods: periods,
        assumptions: {
          ...model.assumptions,
          // Facts, not opinions: these track the filings, never the analyst.
          netDebt: Number.isFinite(feedNetDebt) ? feedNetDebt : model.assumptions.netDebt,
          sharesOutstanding: (fin.sharesOutstanding as number) || model.assumptions.sharesOutstanding,
        },
      };

      const saved = await fetch("/api/model", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(refreshed),
      });
      if (!saved.ok) {
        setRefreshNotice({
          tone: "error",
          lines: ["Refreshed data could not be saved. Reload the page before editing further."],
        });
        return;
      }

      setModel(refreshed);
      setPrevAssumptions(JSON.stringify(refreshed.assumptions));
      // Point the drift alert at the snapshot we just took, so it compares the
      // refreshed conclusion against the pre-refresh one.
      setLastVersion({ versionNum: snapshot.versionNum, baseIVPS: snapshot.baseIVPS });

      // Did the conclusion move? Each rating is scored the way it actually stood —
      // the old one against the old price, the new one against the new price.
      //
      // RatingDriftAlert deliberately cannot answer this: it scores both intrinsic
      // values against the *current* price to isolate valuation drift, so a name
      // that crossed HOLD → BUY purely because the stock fell never trips it. That
      // is exactly the case a refresh exists to surface, so it is reported here.
      const newBaseIVPS = ivpsOf(refreshed.assumptions, refreshed.historicalPeriods, "base");
      const priorRating = ratingFromIVPS(baseIVPS, priorPrice);
      const newRating = ratingFromIVPS(newBaseIVPS, newPrice);
      const ratingMoved = !!priorRating && !!newRating && priorRating !== newRating;

      const lines: string[] = [];
      if (ratingMoved) {
        lines.push(`Rating moved ${priorRating} → ${newRating} on this refresh.`);
      }
      lines.push(`Snapshotted as version ${snapshot.versionNum}, then refreshed from the feed.`);
      if (priorPrice > 0 && Math.abs(newPrice - priorPrice) / priorPrice > 0.001) {
        const move = ((newPrice - priorPrice) / priorPrice) * 100;
        lines.push(
          `Market price $${priorPrice.toFixed(2)} → $${newPrice.toFixed(2)} ` +
          `(${move >= 0 ? "+" : ""}${move.toFixed(1)}%). Rating and upside now score against the new price.`,
        );
      }
      if (baseIVPS !== null && newBaseIVPS !== null && baseIVPS !== 0) {
        const move = ((newBaseIVPS - baseIVPS) / Math.abs(baseIVPS)) * 100;
        if (Math.abs(move) > 0.1) {
          lines.push(
            `Base intrinsic value $${baseIVPS.toFixed(2)} → $${newBaseIVPS.toFixed(2)} ` +
            `(${move >= 0 ? "+" : ""}${move.toFixed(1)}%), from the newly reported figures.`,
          );
        }
      }
      const baseYearMoved = priorBaseYear !== undefined && newBaseYear !== priorBaseYear;
      if (baseYearMoved) {
        lines.push(
          `Base year moved FY${priorBaseYear} → FY${newBaseYear}. Opening balance-sheet assumptions ` +
          `still reference FY${priorBaseYear} — use "Re-derive from Filings" in the Assumptions tab ` +
          `to rebuild them, which discards manual overrides.`,
        );
      }
      lines.push("Assumptions were left untouched; only reported figures and market price were replaced.");

      setRefreshNotice({ tone: ratingMoved || baseYearMoved ? "warn" : "ok", lines });
    } catch (err) {
      setRefreshNotice({
        tone: "error",
        lines: [`Refresh failed: ${err instanceof Error ? err.message : "network error"}. The model is unchanged.`],
      });
    } finally {
      setRefreshing(false);
    }
  }

  async function exportExcel() {
    if (!model) return;
    setExporting(true);
    const res = await fetch("/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(model),
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${model.ticker}_DCF_${new Date().toISOString().slice(0, 10)}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
    setExporting(false);
  }

  if (!model) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-gray-400">Loading model...</div>
      </div>
    );
  }


  const currentPrice = model.currentPrice ?? 0;
  const upside = baseIVPS && currentPrice > 0 ? ((baseIVPS - currentPrice) / currentPrice) * 100 : null;
  const latestPeriod = model.historicalPeriods[0];
  const marketCap = currentPrice > 0 && model.assumptions.sharesOutstanding > 0
    ? (currentPrice * model.assumptions.sharesOutstanding) / 1000
    : null;
  const modelDate = new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <nav className="bg-white border-b border-gray-200 px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href="/dashboard" className="text-[#0f2744] font-bold text-sm tracking-tight hover:text-[#1a3a5c] transition-colors">BOE DCF</Link>
          <span className="text-gray-200">›</span>
          <span className="font-mono font-bold text-gray-900 text-sm">{model.ticker}</span>
          <span className="text-gray-400 text-sm hidden sm:inline">{model.companyName}</span>
        </div>
        <div className="flex items-center gap-2">
          <ScenarioSelector value={model.activeScenario} onChange={handleScenarioChange} />
          <Button
            variant="secondary"
            size="sm"
            onClick={refreshFromFilings}
            loading={refreshing}
            title="Snapshot this model, then reload reported financials and market price. Assumptions are not changed."
          >
            Refresh Data
          </Button>
          <Button variant="secondary" size="sm" onClick={save} loading={saving}>Save</Button>
          <Button size="sm" onClick={exportExcel} loading={exporting}>Export Excel</Button>
        </div>
      </nav>

      {/* Company Header Strip */}
      <div className="bg-[#0f2744] text-white px-6 py-3 flex items-center justify-between flex-wrap gap-y-2">
        <div className="flex items-center gap-6 flex-wrap">
          <div>
            <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Ticker</p>
            <p className="text-base font-bold font-mono">{model.ticker}</p>
          </div>
          {model.sector && (
            <div className="border-l border-blue-700 pl-6">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Sector</p>
              <p className="text-sm font-medium">{model.sector}</p>
            </div>
          )}
          {model.industry && (
            <div className="border-l border-blue-700 pl-6">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Industry</p>
              <p className="text-sm font-medium">{model.industry}</p>
            </div>
          )}
          {currentPrice > 0 && (
            <div className="border-l border-blue-700 pl-6">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Current Price</p>
              <p className="text-sm font-mono font-bold">${currentPrice.toFixed(2)}</p>
            </div>
          )}
          {marketCap && (
            <div className="border-l border-blue-700 pl-6">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">
                <FinancialTerm term="Mkt Cap" className="text-blue-300" />
              </p>
              <p className="text-sm font-mono font-bold">${marketCap.toFixed(1)}B</p>
            </div>
          )}
          {baseIVPS && (
            <div className="border-l border-blue-700 pl-6">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">
                <FinancialTerm term="Base IVPS" className="text-blue-300" />
              </p>
              <p className="text-sm font-mono font-bold">${baseIVPS.toFixed(2)}</p>
            </div>
          )}
          {upside !== null && (
            <div className="border-l border-blue-700 pl-6">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Upside / (Downside)</p>
              <p className={`text-sm font-mono font-bold ${upside >= 0 ? "text-green-400" : "text-red-400"}`}>
                {upside >= 0 ? "+" : ""}{upside.toFixed(1)}%
              </p>
            </div>
          )}
          {latestPeriod && (
            <div className="border-l border-blue-700 pl-6">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Base Year</p>
              <p className="text-sm font-mono">FY{latestPeriod.year}A</p>
            </div>
          )}
        </div>
        <div className="text-right">
          <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Model Date</p>
          <p className="text-xs text-blue-200 font-mono">{modelDate}</p>
          <p className="text-[10px] text-blue-400 mt-0.5">BOE Analytics — For Internal Use Only</p>
        </div>
      </div>

      <div className="bg-white border-b border-gray-200 px-6 overflow-x-auto">
        <div className="flex min-w-max">
          {([
            { id: "output", label: "DCF Output" },
            { id: "assumptions", label: "Assumptions" },
            { id: "financials", label: "Financials" },
            { id: "comps", label: "Comps" },
            { id: "charts", label: "Charts" },
            { id: "versions", label: "Version History" },
            { id: "trace", label: "Formula Trace" },
            { id: "interview", label: "MD Interview" },
            { id: "memo", label: "Investment Memo" },
            { id: "qc", label: "QC Review" },
          ] as const).map(({ id: tab, label }) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap uppercase tracking-wider ${
                activeTab === tab
                  ? "border-[#0f2744] text-[#0f2744]"
                  : "border-transparent text-gray-400 hover:text-gray-600 hover:border-gray-300"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <main className="flex-1 max-w-7xl mx-auto w-full px-6 py-6">
        {refreshNotice && (
          <div
            className={`border rounded-xl px-5 py-3 mb-4 ${
              refreshNotice.tone === "error"
                ? "bg-red-50 border-red-300 text-red-900"
                : refreshNotice.tone === "warn"
                  ? "bg-amber-50 border-amber-300 text-amber-900"
                  : "bg-blue-50 border-blue-200 text-blue-900"
            }`}
          >
            <div className="flex items-start justify-between gap-4">
              <ul className="space-y-1">
                {refreshNotice.lines.map((line, i) => (
                  <li key={i} className="text-xs leading-relaxed flex gap-2">
                    <span aria-hidden="true">&bull;</span>
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
              <button
                onClick={() => setRefreshNotice(null)}
                className="text-xs font-semibold underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {activeTab === "output" && (
          <div className="space-y-6">
            {(() => {
              const drift = detectRatingDrift(baseIVPS, lastVersion?.baseIVPS, currentPrice);
              return isMaterialMove(drift) && drift ? (
                <RatingDriftAlert
                  drift={drift}
                  fromVersion={lastVersion?.versionNum}
                  modelId={model.id}
                />
              ) : null;
            })()}
            {baseIVPS && bearIVPS && bullIVPS && (
              <DCFExecutiveSummary
                model={model}
                baseIVPS={baseIVPS}
                bearIVPS={bearIVPS}
                bullIVPS={bullIVPS}
              />
            )}
            <DCFOutput model={model} scenario={model.activeScenario} />
          </div>
        )}
        {activeTab === "assumptions" && (
          <AssumptionsPanel
            ticker={model.ticker}
            companyName={model.companyName}
            sector={model.sector ?? ""}
            industry={model.industry ?? ""}
            historicalPeriods={model.historicalPeriods}
            assumptions={model.assumptions}
            sources={model.assumptionSources}
            aiNarrative={model.aiNarrative}
            currentPrice={model.currentPrice}
            onUpdate={handleAssumptionsUpdate}
          />
        )}
        {activeTab === "financials" && (
          <FinancialsTab model={model} />
        )}
        {activeTab === "comps" && (
          <ValuationComps model={model} />
        )}
        {activeTab === "charts" && (
          <ChartsTab model={model} />
        )}
        {activeTab === "versions" && (
          <VersionHistory
            model={model}
            onRestore={(restored) => {
              setModel(restored);
              setPrevAssumptions(JSON.stringify(restored.assumptions));
            }}
            currentBaseIVPS={baseIVPS}
            currentBearIVPS={bearIVPS}
            currentBullIVPS={bullIVPS}
          />
        )}
        {activeTab === "trace" && (
          <FormulaTrace model={model} />
        )}
        {activeTab === "interview" && (
          <MDInterview model={model} />
        )}
        {activeTab === "memo" && (
          <InvestmentMemo model={model} />
        )}
        {activeTab === "qc" && (
          <QCReview model={model} />
        )}
      </main>

      <AnalystCopilot
        model={model}
        baseIVPS={baseIVPS}
        bearIVPS={bearIVPS}
        bullIVPS={bullIVPS}
      />
    </div>
  );
}
