"use client";
import { useState, useEffect, useMemo, useRef, useCallback, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type {
  DCFAssumptions, DCFModel, CompanySearchResult, FinancialPeriod, AssumptionProvenance,
} from "@/types/model";
import { deriveBaselineAssumptions, reconcileWithBaseline } from "@/lib/assumptionDefaults";
import { validateAssumptions } from "@/lib/assumptionValidation";

/**
 * Assumptions are derived from each company's reported financials — there is
 * deliberately no generic per-company default here. A shared static block was the
 * root cause of models silently valuing every company on a 15% EBIT margin when the
 * assumption service failed. See lib/assumptionDefaults.ts.
 */

// Common company name → ticker lookup (works without FMP search)
const NAME_MAP: Record<string, string> = {
  apple: "AAPL", microsoft: "MSFT", google: "GOOGL", alphabet: "GOOGL",
  amazon: "AMZN", meta: "META", facebook: "META", tesla: "TSLA",
  nvidia: "NVDA", netflix: "NFLX", salesforce: "CRM", adobe: "ADBE",
  intel: "INTC", amd: "AMD", qualcomm: "QCOM", broadcom: "AVGO",
  paypal: "PYPL", visa: "V", mastercard: "MA", jpmorgan: "JPM",
  "bank of america": "BAC", goldman: "GS", "morgan stanley": "MS",
  berkshire: "BRK.B", johnson: "JNJ", pfizer: "PFE", unitedhealth: "UNH",
  walmart: "WMT", disney: "DIS", nike: "NKE", cocacola: "KO",
  "coca cola": "KO", pepsi: "PEP", pepsico: "PEP", exxon: "XOM",
  chevron: "CVX", boeing: "BA", caterpillar: "CAT", "3m": "MMM",
  uber: "UBER", lyft: "LYFT", airbnb: "ABNB", spotify: "SPOT",
  twitter: "X", snap: "SNAP", pinterest: "PINS", shopify: "SHOP",
  square: "SQ", block: "SQ", palantir: "PLTR", snowflake: "SNOW",
  crowdstrike: "CRWD", datadog: "DDOG", twilio: "TWLO", zoom: "ZM",
  oracle: "ORCL", ibm: "IBM", cisco: "CSCO", dell: "DELL", hp: "HPQ",
  amc: "AMC", gamestop: "GME", rivian: "RIVN", lucid: "LCID",
};

function resolveInput(input: string): string | null {
  const lower = input.trim().toLowerCase();
  if (NAME_MAP[lower]) return NAME_MAP[lower];
  // Check if any key starts with the input
  for (const [name, sym] of Object.entries(NAME_MAP)) {
    if (name.startsWith(lower) && lower.length >= 3) return sym;
  }
  return null;
}

/** Outcome of building one model, so single and bulk paths can share the pipeline. */
interface BuildResult {
  ticker: string;
  id?: string;
  companyName?: string;
  error?: string;
  notices: string[];
}

interface Suggestion {
  symbol: string;
  name: string;
}

interface ExistingModel {
  id: string;
  ticker: string;
  companyName: string;
  updatedAt: string;
}

export default function NewModelPage() {
  // useSearchParams needs a Suspense boundary in a prerendered route.
  return (
    <Suspense fallback={<div className="min-h-screen bg-gray-50" />}>
      <NewModelContent />
    </Suspense>
  );
}

function NewModelContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // Deep link from BOE Analytics (improvement #3): /model/new?ticker=AAPL[&build=1].
  // Read at initialisation rather than in an effect so there is no cascading render.
  const deepLinkTicker = (searchParams.get("ticker") ?? "").trim().toUpperCase();

  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [query, setQuery] = useState(deepLinkTicker);
  // Remote results are stamped with the query they answered, so a stale response
  // never gets shown against newer input — and so nothing has to be cleared from an
  // effect, which is what made this a cascading render.
  const [remote, setRemote] = useState<{ query: string; items: Suggestion[] }>({ query: "", items: [] });
  const [selectedTicker, setSelectedTicker] = useState(deepLinkTicker);
  const [dropOpen, setDropOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [notices, setNotices] = useState<string[]>([]);
  const [pendingModelId, setPendingModelId] = useState<string | null>(null);
  const [existing, setExisting] = useState<ExistingModel[]>([]);
  const [bulkInput, setBulkInput] = useState("");
  const [bulkResults, setBulkResults] = useState<BuildResult[]>([]);
  const [overrideDuplicate, setOverrideDuplicate] = useState(false);
  const [bulkDecision, setBulkDecision] = useState<"skip" | "all" | null>(null);
  const autoBuiltRef = useRef(false);

  // Existing coverage, for the duplicate-ticker warning (improvement #7).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/model");
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data)) setExisting(data as ExistingModel[]);
      } catch { /* duplicate warning is advisory; ignore failures */ }
    })();
    return () => { cancelled = true; };
  }, []);

  // The local lookup is derived state, not synchronised state — computing it during
  // render is both simpler and correct. It previously lived in an effect that called
  // setState synchronously on every keystroke, queueing a second render each time.
  const localSuggestions = useMemo<Suggestion[]>(() => {
    const lower = query.trim().toLowerCase();
    if (lower.length < 2) return [];
    const seen = new Set<string>();
    const out: Suggestion[] = [];
    for (const [name, sym] of Object.entries(NAME_MAP)) {
      if (!name.includes(lower) && !sym.toLowerCase().includes(lower)) continue;
      if (seen.has(sym)) continue;
      seen.add(sym);
      out.push({ symbol: sym, name: name.replace(/\b\w/g, (c) => c.toUpperCase()) });
    }
    return out.slice(0, 8);
  }, [query]);

  // FMP results win when they answer the current query; the local list covers the
  // gap before they land, and whenever search is unavailable.
  const suggestions = remote.query === query && remote.items.length > 0
    ? remote.items
    : localSuggestions;
  const showDrop = dropOpen && suggestions.length > 0;

  useEffect(() => {
    if (query.trim().length < 2) return;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/financials?action=search&q=${encodeURIComponent(query)}`);
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          setRemote({
            query,
            items: data.slice(0, 8).map((d: CompanySearchResult) => ({ symbol: d.symbol, name: d.name })),
          });
        }
      } catch { /* FMP search unavailable, local results already shown */ }
    }, 400);
    return () => clearTimeout(timer);
  }, [query]);

  function pickSuggestion(sym: string, name: string) {
    setQuery(`${sym} — ${name}`);
    setSelectedTicker(sym);
    setDropOpen(false);
    setOverrideDuplicate(false);
  }

  function resolveTicker(): string {
    if (selectedTicker) return selectedTicker;
    const resolved = resolveInput(query);
    return resolved ?? query.trim().toUpperCase().split(/[\s—]+/)[0];
  }

  /** Tickers parsed from the bulk box, de-duplicated within the list itself. */
  const bulkTickers = useMemo(
    () => Array.from(new Set(
      bulkInput.split(/[\s,;\n]+/).map((t) => t.trim().toUpperCase()).filter(Boolean),
    )),
    [bulkInput],
  );

  const existingTickers = useMemo(
    () => new Set(existing.map((m) => m.ticker.toUpperCase())),
    [existing],
  );

  /**
   * Bulk names that already have a model (improvement #7 applied to improvement #4).
   * Bulk create previously de-duplicated only *within* the pasted list, so pasting a
   * coverage list twice silently produced a second model for every name.
   */
  const bulkDuplicates = useMemo(
    () => bulkTickers.filter((t) => existingTickers.has(t)),
    [bulkTickers, existingTickers],
  );

  const duplicates = (() => {
    const sym = resolveTicker();
    if (!sym) return [];
    return existing.filter((m) => m.ticker.toUpperCase() === sym.toUpperCase());
  })();

  /**
   * Builds one model end to end: load filings → derive grounded baseline → adjust with
   * AI → reconcile → validate → save. Returns what happened rather than navigating, so
   * the bulk path can run it repeatedly.
   */
  const buildOne = useCallback(async (
    sym: string,
    onStatus?: (s: string) => void,
  ): Promise<BuildResult> => {
    const runNotices: string[] = [];

    onStatus?.(`Loading financials for ${sym}...`);
    const finRes = await fetch(`/api/financials?action=load&ticker=${sym}`);
    const finText = await finRes.text();
    if (!finText) return { ticker: sym, error: "Empty response from server", notices: runNotices };

    let fin: Record<string, unknown>;
    try { fin = JSON.parse(finText); }
    catch { return { ticker: sym, error: `Invalid response: ${finText.slice(0, 200)}`, notices: runNotices }; }
    if (fin.error) return { ticker: sym, error: `Could not load financials: ${fin.error}`, notices: runNotices };

    // Drop unreported fiscal years (FMP can return an empty upcoming FY row)
    const periods = (fin.periods as FinancialPeriod[] | undefined ?? []).filter((p) => p.revenue > 0);

    // Without reported financials nothing can be grounded, and a model built on
    // generic constants is a template rather than a valuation. Refuse rather than
    // emit something that will be read as a rating.
    if (periods.length === 0) {
      return {
        ticker: sym,
        error: `No reported financials available for ${sym}. A DCF cannot be grounded without ` +
               `them — check the ticker, or load the filings on BOE Analytics first.`,
        notices: runNotices,
      };
    }

    // ── Grounded baseline, computed before the AI is consulted ──────────────
    // This is the model's floor: every assumption traceable to reported actuals.
    const profile = fin.profile as Record<string, unknown> | undefined;
    const marketCapUsd = (profile?.marketCap ?? profile?.mktCap) as number | undefined;
    const companyName = (profile?.companyName as string) ?? sym;
    const baseline = deriveBaselineAssumptions(periods, { marketCapUsd });
    const facts = {
      netDebt: (fin.netDebt as number) / 1e6,
      sharesOutstanding: fin.sharesOutstanding as number,
    };

    onStatus?.(`Generating AI assumptions for ${sym}...`);
    let assumptions: DCFAssumptions = { ...baseline.assumptions, ...facts };
    let provenance: AssumptionProvenance = "derived";
    let sources: DCFModel["assumptionSources"] = [];
    let narrative = "";

    try {
      const aiRaw = await fetch("/api/assumptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ticker: sym,
          companyName,
          sector: (profile?.sector as string) ?? "Unknown",
          industry: (profile?.industry as string) ?? "Unknown",
          historicalPeriods: periods,
          marketCapUsd,
        }),
      });

      if (!aiRaw.ok) {
        // Never swallow this. A failed assumption call used to leave the model on
        // generic constants with no indication anything had gone wrong.
        const detail = await aiRaw.text().catch(() => "");
        let reason = `HTTP ${aiRaw.status}`;
        try {
          const parsed = JSON.parse(detail) as { error?: string };
          if (parsed.error) reason = parsed.error;
        } catch { if (detail) reason = detail.slice(0, 160); }
        runNotices.push(
          `AI assumption service unavailable (${reason}). Model built from reported ` +
          `financials only — forward-looking adjustments and narrative are missing.`,
        );
      } else {
        const aiRes = await aiRaw.json() as {
          assumptions?: Partial<DCFAssumptions>;
          sources?: DCFModel["assumptionSources"];
          narrative?: string;
          rejected?: string[];
        };
        const reconciled = reconcileWithBaseline(
          { ...baseline.assumptions, ...facts },
          aiRes.assumptions,
          periods,
        );
        assumptions = { ...reconciled.assumptions, ...facts };
        provenance = "ai-adjusted";
        sources = aiRes.sources ?? [];
        narrative = aiRes.narrative ?? "";

        const rejected = [...(aiRes.rejected ?? []), ...reconciled.rejected];
        if (rejected.length > 0) {
          runNotices.push(
            `${rejected.length} AI assumption(s) were rejected as inconsistent with ` +
            `reported financials and reverted to the derived baseline: ${rejected.join(", ")}.`,
          );
        }
      }
    } catch (err) {
      runNotices.push(
        `AI assumption service could not be reached (${err instanceof Error ? err.message : "network error"}). ` +
        `Model built from reported financials only.`,
      );
    }

    // ── Validate before persisting ──────────────────────────────────────────
    const warnings = validateAssumptions(assumptions, periods);
    for (const w of warnings.filter((x) => x.severity === "critical")) {
      runNotices.push(`${w.label}: ${w.message}`);
    }

    onStatus?.(`Saving ${sym}...`);
    const model: Partial<DCFModel> = {
      ticker: sym,
      companyName,
      currency: (profile?.currency as string) ?? "USD",
      currentPrice: (profile?.price as number) ?? 0,
      historicalPeriods: periods,
      assumptions,
      assumptionSources: sources,
      aiNarrative: narrative,
      activeScenario: "base",
      assumptionProvenance: provenance,
      ungroundedFields: baseline.ungrounded,
    };

    const save = await fetch("/api/model", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(model),
    }).then((r) => r.json()) as { id?: string; error?: string };

    if (!save.id) {
      return { ticker: sym, error: save.error ?? "Could not save model", notices: runNotices };
    }
    return { ticker: sym, id: save.id, companyName, notices: runNotices };
  }, []);

  const buildModel = useCallback(async (tickerOverride?: string) => {
    const sym = tickerOverride ?? resolveTicker();
    if (!sym) return;

    setLoading(true);
    setError("");
    setNotices([]);
    setPendingModelId(null);

    const result = await buildOne(sym, setStatus);

    setStatus("");
    setLoading(false);

    if (result.error) { setError(result.error); return; }

    // Surface degradations before navigating away, so they are not missed.
    if (result.notices.length > 0) {
      setNotices(result.notices);
      setPendingModelId(result.id ?? null);
      return;
    }
    router.push(`/model/${result.id}`);
    // resolveTicker reads state; buildOne and router are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildOne, router, selectedTicker, query]);

  /** Bulk build for a whole coverage list (improvement #4). */
  async function buildBulk() {
    const tickers = bulkDecision === "skip"
      ? bulkTickers.filter((t) => !existingTickers.has(t))
      : bulkTickers;

    if (tickers.length === 0) {
      setError(
        bulkTickers.length > 0
          ? "Every ticker in that list already has a model, so there is nothing to build."
          : "",
      );
      return;
    }

    setLoading(true);
    setError("");
    setBulkResults([]);

    const done: BuildResult[] = [];
    for (let i = 0; i < tickers.length; i++) {
      const sym = tickers[i];
      setStatus(`Building ${i + 1} of ${tickers.length} — ${sym}...`);
      try {
        const result = await buildOne(sym);
        done.push(result);
      } catch (err) {
        done.push({
          ticker: sym,
          error: err instanceof Error ? err.message : "Unexpected failure",
          notices: [],
        });
      }
      // Show progress as it completes rather than only at the end.
      setBulkResults([...done]);
    }

    setStatus("");
    setLoading(false);
  }

  // With ?build=1 the deep link builds immediately, so Analytics can hand off in one
  // click. Guarded by a ref because this must fire once, not on every param change.
  // Deferred to a task so the prefilled page commits before the build starts updating
  // state — otherwise the first render is a cascading one.
  useEffect(() => {
    if (!deepLinkTicker || autoBuiltRef.current) return;
    if (searchParams.get("build") !== "1") return;
    autoBuiltRef.current = true;
    const t = setTimeout(() => { void buildModel(deepLinkTicker); }, 0);
    return () => clearTimeout(t);
  }, [deepLinkTicker, searchParams, buildModel]);

  const bulkOk = bulkResults.filter((r) => r.id).length;
  const bulkFailed = bulkResults.filter((r) => r.error).length;

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
        <span className="text-xl font-bold text-blue-700">BOE DCF</span>
        <Link href="/dashboard" className="text-sm text-gray-500 hover:text-gray-800">
          Coverage Universe
        </Link>
      </nav>

      <main className="max-w-2xl mx-auto px-6 py-16 text-center">
        <h1 className="text-3xl font-bold text-gray-900 mb-2">New DCF Model</h1>
        <p className="text-gray-500 mb-6">
          {mode === "single"
            ? "Search by company name or ticker symbol."
            : "Paste a coverage list — one ticker per line, or comma separated."}
        </p>

        {/* Mode toggle */}
        <div className="inline-flex items-center border border-gray-200 rounded-lg overflow-hidden mb-8">
          {(["single", "bulk"] as const).map((m) => (
            <button
              key={m}
              onClick={() => { setMode(m); setError(""); setNotices([]); setBulkResults([]); setBulkDecision(null); }}
              disabled={loading}
              className={`px-4 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                mode === m ? "bg-[#0f2744] text-white" : "bg-white text-gray-600 hover:bg-gray-50"
              }`}
            >
              {m === "single" ? "Single Model" : "Bulk Create"}
            </button>
          ))}
        </div>

        <div className="flex flex-col items-center gap-6">
          {mode === "single" ? (
            <>
              <div className="w-full max-w-md relative">
                <Input
                  label="Company Name or Ticker"
                  placeholder="Apple, Tesla, MSFT, GOOGL..."
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setSelectedTicker("");
                    setError("");
                    setOverrideDuplicate(false);
                    setDropOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !loading && (duplicates.length === 0 || overrideDuplicate)) {
                      setDropOpen(false); buildModel();
                    }
                    if (e.key === "Escape") setDropOpen(false);
                  }}
                  onFocus={() => setDropOpen(true)}
                  onBlur={() => setTimeout(() => setDropOpen(false), 150)}
                />
                {showDrop && suggestions.length > 0 && (
                  <ul className="absolute z-50 w-full mt-1 bg-white border border-gray-200 rounded-md shadow-lg max-h-64 overflow-y-auto">
                    {suggestions.map((s) => (
                      <li
                        key={s.symbol}
                        className="flex items-center justify-between px-4 py-2.5 cursor-pointer hover:bg-blue-50 text-sm"
                        onMouseDown={() => pickSuggestion(s.symbol, s.name)}
                      >
                        <span className="font-mono font-bold text-blue-700 mr-3">{s.symbol}</span>
                        <span className="text-gray-700 flex-1 text-left">{s.name}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Duplicate-ticker warning (improvement #7) */}
              {duplicates.length > 0 && !overrideDuplicate && (
                <div className="w-full max-w-md text-left bg-amber-50 border border-amber-300 rounded-md px-4 py-3">
                  <p className="text-sm font-semibold text-amber-900">
                    {duplicates.length === 1
                      ? `A model already exists for ${duplicates[0].ticker}`
                      : `${duplicates.length} models already exist for ${duplicates[0].ticker}`}
                  </p>
                  <ul className="mt-2 space-y-1">
                    {duplicates.map((d) => (
                      <li key={d.id} className="text-xs text-amber-900 flex items-center gap-2">
                        <Link href={`/model/${d.id}`} className="font-semibold underline">
                          {d.companyName}
                        </Link>
                        <span className="text-amber-700 font-mono">
                          updated {new Date(d.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" })}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-amber-800 mt-2">
                    Open the existing model to update it, or create a second one if you intend a
                    separate scenario.
                  </p>
                  <Button
                    onClick={() => setOverrideDuplicate(true)}
                    size="sm"
                    variant="secondary"
                    className="mt-2"
                  >
                    Create another anyway
                  </Button>
                </div>
              )}
            </>
          ) : (
            <div className="w-full max-w-md text-left">
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Tickers
              </label>
              <textarea
                value={bulkInput}
                onChange={(e) => { setBulkInput(e.target.value); setBulkDecision(null); setError(""); }}
                placeholder={"AAPL\nMSFT\nGOOGL, AMZN\nNVDA"}
                rows={6}
                disabled={loading}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300 disabled:bg-gray-50"
              />
              <p className="text-xs text-gray-400 mt-1.5">
                Built one at a time so a single bad ticker cannot fail the batch. Duplicates in
                your list are collapsed automatically.
              </p>

              {bulkDuplicates.length > 0 && !bulkDecision && (
                <div className="mt-3 bg-amber-50 border border-amber-300 rounded-md px-4 py-3">
                  <p className="text-sm font-semibold text-amber-900">
                    {bulkDuplicates.length} of {bulkTickers.length} already have a model
                  </p>
                  <p className="text-xs text-amber-900 mt-1 font-mono break-words">
                    {bulkDuplicates.join(", ")}
                  </p>
                  <p className="text-xs text-amber-800 mt-2">
                    Building again creates a second model for each — legitimate for a separate
                    scenario, but rarely what you want from a pasted coverage list.
                  </p>
                  <div className="flex items-center gap-2 mt-2 flex-wrap">
                    <Button onClick={() => setBulkDecision("skip")} size="sm">
                      Skip these, build the other {bulkTickers.length - bulkDuplicates.length}
                    </Button>
                    <Button onClick={() => setBulkDecision("all")} size="sm" variant="secondary">
                      Build all {bulkTickers.length} anyway
                    </Button>
                  </div>
                </div>
              )}

              {bulkDuplicates.length > 0 && bulkDecision && (
                <p className="text-xs text-gray-500 mt-2">
                  {bulkDecision === "skip"
                    ? `Skipping ${bulkDuplicates.length} already covered — building ${bulkTickers.length - bulkDuplicates.length}.`
                    : `Building all ${bulkTickers.length}, including ${bulkDuplicates.length} that already have a model.`}
                  {" "}
                  <button
                    onClick={() => setBulkDecision(null)}
                    className="underline font-semibold"
                  >
                    Change
                  </button>
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="w-full max-w-md text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-4 py-3">
              {error}
            </div>
          )}

          {notices.length > 0 && (
            <div className="w-full max-w-md text-left bg-amber-50 border border-amber-300 rounded-md px-4 py-3">
              <p className="text-sm font-semibold text-amber-900 mb-2">
                Model created with reduced confidence
              </p>
              <ul className="space-y-1.5">
                {notices.map((n, i) => (
                  <li key={i} className="text-xs text-amber-900 leading-relaxed flex gap-2">
                    <span aria-hidden="true">•</span>
                    <span>{n}</span>
                  </li>
                ))}
              </ul>
              {pendingModelId && (
                <Button
                  onClick={() => router.push(`/model/${pendingModelId}`)}
                  size="sm"
                  className="mt-3"
                >
                  Open model anyway →
                </Button>
              )}
            </div>
          )}

          {/* Bulk results */}
          {bulkResults.length > 0 && (
            <div className="w-full max-w-md text-left bg-white border border-gray-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-700">
                  {bulkOk} built{bulkFailed > 0 ? `, ${bulkFailed} failed` : ""}
                </span>
                {bulkOk > 0 && !loading && (
                  <Link href="/dashboard" className="text-xs font-semibold text-blue-700 underline">
                    View Coverage Universe →
                  </Link>
                )}
              </div>
              <ul className="divide-y divide-gray-100">
                {bulkResults.map((r) => (
                  <li key={r.ticker} className="px-4 py-2.5 flex items-start gap-3">
                    <span className="font-mono font-bold text-xs text-gray-900 w-16 shrink-0">
                      {r.ticker}
                    </span>
                    {r.error ? (
                      <span className="text-xs text-red-700 flex-1">{r.error}</span>
                    ) : (
                      <span className="text-xs flex-1">
                        <Link href={`/model/${r.id}`} className="text-blue-700 font-semibold underline">
                          {r.companyName ?? r.ticker}
                        </Link>
                        {r.notices.length > 0 && (
                          <span className="block text-amber-700 mt-0.5">
                            {r.notices.length} warning{r.notices.length === 1 ? "" : "s"} — open to review
                          </span>
                        )}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {status && (
            <div className="flex items-center gap-2 text-sm text-blue-700 bg-blue-50 px-4 py-2 rounded-full">
              <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
              {status}
            </div>
          )}

          {mode === "single" ? (
            <Button
              onClick={() => buildModel()}
              disabled={!query.trim() || (duplicates.length > 0 && !overrideDuplicate)}
              loading={loading}
              size="lg"
              className="px-10"
            >
              Build Model →
            </Button>
          ) : (
            <Button
              onClick={buildBulk}
              disabled={!bulkInput.trim() || (bulkDuplicates.length > 0 && !bulkDecision)}
              loading={loading}
              size="lg"
              className="px-10"
            >
              Build All →
            </Button>
          )}
        </div>
      </main>
    </div>
  );
}
