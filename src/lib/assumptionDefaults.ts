/**
 * Deterministic Assumption Baseline
 *
 * Every DCF starts here: a full set of assumptions derived from the company's own
 * reported financials. No generic constants, no per-company guesswork.
 *
 * The AI layer (lib/claude.ts) *adjusts* this baseline for forward outlook. It does
 * not author it. If the AI is unavailable, this baseline is still a defensible model
 * grounded in actuals — which is the difference between "degraded" and "wrong".
 *
 * Background: BOE DCF previously fell back to a hardcoded 15% EBIT margin for every
 * company when the assumption service failed, producing confident SELL ratings on
 * companies earning twice that. See deriveEbitMargins below.
 */

import type { DCFAssumptions, FinancialPeriod } from "@/types/model";
import { deriveDriversFromHistory } from "@/lib/projection";

/**
 * Market inputs for the cost-of-capital estimate. These are the only genuinely
 * external numbers in this file and they are NOT company-specific — review them
 * quarterly. Any model relying on them is flagged as `wacc-estimated` so an analyst
 * knows to substitute a real bottom-up WACC.
 */
export const MARKET_INPUTS = {
  riskFreeRate: 0.043,   // 10Y UST
  equityRiskPremium: 0.05,
  defaultBeta: 1.0,      // no beta feed wired up; 1.0 = market, deliberately neutral
  reviewedOn: "2026-08-13",
} as const;

/** Number of forecast years the engine projects. */
const PROJECTION_YEARS = 5;

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : 0;
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function finite(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/** EBIT margin per period, newest first, excluding periods with no revenue. */
export function historicalEbitMargins(hist: FinancialPeriod[]): number[] {
  return hist
    .filter((p) => p.revenue > 0)
    .map((p) => p.ebit / p.revenue)
    .filter((m) => Number.isFinite(m));
}

/**
 * Trailing EBIT margin, recency-weighted across up to 3 years.
 *
 * A single year can be distorted by one-offs, so we blend — but we weight the most
 * recent year heaviest, because that is what an analyst anchors on. This is the
 * number the KPI panel already displays; the model must start from the same place.
 */
export function trailingEbitMargin(hist: FinancialPeriod[]): number | null {
  const margins = historicalEbitMargins(hist).slice(0, 3);
  if (margins.length === 0) return null;
  const weights = [0.5, 0.3, 0.2].slice(0, margins.length);
  const wsum = weights.reduce((s, w) => s + w, 0);
  return margins.reduce((s, m, i) => s + m * weights[i], 0) / wsum;
}

/**
 * Bear / Base / Bull EBIT margins anchored on the trailing actual.
 *
 * Spreads are *proportional* to the margin level, not absolute. A 3pt swing is
 * routine for a 32%-margin software company and catastrophic for a 4%-margin
 * grocer, so a fixed ±5pt band (the old behaviour) is wrong at both ends. Where
 * history is volatile we widen the band to reflect that.
 */
export function deriveEbitMargins(hist: FinancialPeriod[]): {
  bear: number; base: number; bull: number;
} | null {
  const base = trailingEbitMargin(hist);
  if (base === null) return null;

  const vol = stdev(historicalEbitMargins(hist).slice(0, 5));

  // Proportional band, widened if the company's own margin history is choppy.
  const down = Math.max(clamp(Math.abs(base) * 0.15, 0.01, 0.06), vol * 1.5);
  const up = Math.max(clamp(Math.abs(base) * 0.10, 0.005, 0.04), vol * 1.0);

  return {
    bear: base - down,
    base,
    bull: base + up,
  };
}

/** Revenue CAGR across the full available history, newest-first ordering. */
export function historicalRevenueCagr(hist: FinancialPeriod[]): number | null {
  const withRev = hist.filter((p) => p.revenue > 0);
  if (withRev.length < 2) return null;
  const newest = withRev[0].revenue;
  const oldest = withRev[withRev.length - 1].revenue;
  const years = withRev.length - 1;
  if (oldest <= 0 || newest <= 0) return null;
  const cagr = Math.pow(newest / oldest, 1 / years) - 1;
  return Number.isFinite(cagr) ? cagr : null;
}

/**
 * A 5-year growth path that fades from the company's recent trend toward the
 * terminal rate. Flat 5%-forever (the old default) implies no competitive decay,
 * which no reviewer would sign off on.
 */
function fadePath(startGrowth: number, terminalRate: number): number[] {
  const path: number[] = [];
  for (let i = 0; i < PROJECTION_YEARS; i++) {
    const t = i / (PROJECTION_YEARS - 1); // 0 → 1
    path.push(startGrowth + (terminalRate - startGrowth) * t * 0.75);
  }
  return path;
}

/**
 * Cost of capital from the company's own capital structure.
 *
 * Cost of equity via CAPM on MARKET_INPUTS; cost of debt from the interest rate
 * implied by the company's actual interest expense and debt balance.
 *
 * Weights use MARKET equity where a market cap is available, falling back to book
 * equity only when it is not. This matters: for a company trading well above book,
 * book weighting overstates the debt share and drags WACC down by several points,
 * which inflates every valuation built on it.
 *
 * Beta is not available from the current data feed, so this remains an estimate and
 * is always flagged as such — never presented as a bottom-up WACC.
 */
export function deriveWacc(
  hist: FinancialPeriod[],
  taxRate: number,
  marketCapUsd?: number,
): { bear: number; base: number; bull: number; isEstimate: true; usedMarketEquity: boolean } {
  const latest = hist[0];
  const debt = ((latest?.shortTermDebt ?? 0) + (latest?.longTermDebt ?? 0)) / 1e6;

  const usedMarketEquity = !!marketCapUsd && marketCapUsd > 0;
  const equity = usedMarketEquity
    ? marketCapUsd! / 1e6
    : (latest?.equity ?? 0) / 1e6;

  const costOfEquity =
    MARKET_INPUTS.riskFreeRate + MARKET_INPUTS.defaultBeta * MARKET_INPUTS.equityRiskPremium;

  const impliedRate = debt > 0
    ? Math.abs((latest?.interestExpense ?? 0) / 1e6) / debt
    : 0;
  const costOfDebt = clamp(finite(impliedRate, 0.05), 0.02, 0.12);

  const total = debt + equity;
  const wd = total > 0 ? clamp(debt / total, 0, 0.6) : 0;
  const we = 1 - wd;

  const base = clamp(
    we * costOfEquity + wd * costOfDebt * (1 - clamp(taxRate, 0, 0.35)),
    0.06,
    0.14,
  );

  // Bear discounts harder, bull discounts softer — symmetric 100bps either side.
  return {
    bear: clamp(base + 0.01, 0.06, 0.16),
    base,
    bull: clamp(base - 0.01, 0.05, 0.14),
    isEstimate: true,
    usedMarketEquity,
  };
}

/**
 * Last-resort constants, used only when there is no usable history at all.
 *
 * A model built from these is NOT a valuation — it is an empty template. Callers
 * must mark it `provenance: "template"` so the UI can withhold a rating.
 */
export const TEMPLATE_ASSUMPTIONS: DCFAssumptions = {
  revenueGrowthBear: [0.02, 0.02, 0.02, 0.02, 0.02],
  revenueGrowthBase: [0.05, 0.05, 0.05, 0.04, 0.04],
  revenueGrowthBull: [0.1, 0.09, 0.08, 0.07, 0.06],
  ebitMarginBear: 0.1,
  ebitMarginBase: 0.15,
  ebitMarginBull: 0.2,
  taxRate: 0.21,
  depreciationPct: 0.04,
  capexPct: 0.05,
  terminalGrowthRate: 0.025,
  waccBear: 0.11,
  waccBase: 0.09,
  waccBull: 0.08,
  projectionYears: PROJECTION_YEARS,
  netDebt: 0,
  sharesOutstanding: 0,
  minorityInterest: 0,
  arDays: 45,
  apDays: 35,
  inventoryDays: 30,
  currentDebtPct: 0.15,
  openingDebt: 0,
  interestRate: 0.05,
  debtRepaymentPct: 0.05,
  newDebtPct: 0,
  openingPPE: 0,
  dividendPctNI: 0,
  buybackPctNI: 0,
  openingCash: 0,
  openingAR: 0,
  openingInventory: 0,
  openingAP: 0,
  openingOtherAssets: 0,
  openingOtherLiabilities: 0,
  openingEquity: 0,
};

export interface BaselineResult {
  assumptions: DCFAssumptions;
  /** True when the baseline is grounded in reported financials. */
  derivedFromActuals: boolean;
  /** Fields that could not be derived and are still generic. */
  ungrounded: string[];
}

export interface BaselineOptions {
  /** Market capitalisation in USD, used to weight WACC by market rather than book equity. */
  marketCapUsd?: number;
}

/**
 * Build a complete assumption set from a company's reported financials.
 *
 * This is the single source of truth for "what should a new model start at". Both
 * the AI path and the AI-unavailable path go through here.
 */
export function deriveBaselineAssumptions(
  hist: FinancialPeriod[],
  opts: BaselineOptions = {},
): BaselineResult {
  const usable = (hist ?? []).filter((p) => p && p.revenue > 0);

  if (usable.length === 0) {
    return {
      assumptions: { ...TEMPLATE_ASSUMPTIONS },
      derivedFromActuals: false,
      ungrounded: ["all — no reported financials available"],
    };
  }

  const ungrounded: string[] = [];
  const drivers = deriveDriversFromHistory(usable);
  const taxRate = drivers.taxRate ?? TEMPLATE_ASSUMPTIONS.taxRate;

  // ── EBIT margin: anchored on trailing actuals ────────────────────────────
  const margins = deriveEbitMargins(usable);
  if (!margins) ungrounded.push("ebitMargin");

  // ── Terminal growth: capped at long-run nominal GDP, never above WACC ────
  const terminalGrowthRate = 0.025;

  // ── Revenue growth: recent trend fading toward terminal ──────────────────
  const cagr = historicalRevenueCagr(usable);
  if (cagr === null) ungrounded.push("revenueGrowth");
  const startGrowth = clamp(cagr ?? 0.05, -0.10, 0.25);
  const basePath = fadePath(startGrowth, terminalGrowthRate);
  const bearPath = basePath.map((g) => clamp(g - Math.max(0.02, Math.abs(g) * 0.4), -0.15, 0.25));
  const bullPath = basePath.map((g) => clamp(g + Math.max(0.015, Math.abs(g) * 0.3), -0.10, 0.35));

  // ── WACC: estimated from capital structure; beta feed not available ──────
  const wacc = deriveWacc(usable, taxRate, opts.marketCapUsd);
  ungrounded.push(
    wacc.usedMarketEquity
      ? "wacc (estimated — beta assumed 1.0; analyst should override with bottom-up cost of equity)"
      : "wacc (estimated — beta assumed 1.0 and no market cap available, so weighted on book equity; analyst should override)",
  );

  // ── Current portion of debt: from the actual balance sheet split ─────────
  const latest = usable[0];
  const totalDebt = (latest.shortTermDebt ?? 0) + (latest.longTermDebt ?? 0);
  const currentDebtPct = totalDebt > 0
    ? clamp((latest.shortTermDebt ?? 0) / totalDebt, 0, 1)
    : TEMPLATE_ASSUMPTIONS.currentDebtPct!;
  if (totalDebt <= 0) ungrounded.push("currentDebtPct");

  const assumptions: DCFAssumptions = {
    ...TEMPLATE_ASSUMPTIONS,
    ...drivers,

    revenueGrowthBase: basePath,
    revenueGrowthBear: bearPath,
    revenueGrowthBull: bullPath,

    ebitMarginBear: margins?.bear ?? TEMPLATE_ASSUMPTIONS.ebitMarginBear,
    ebitMarginBase: margins?.base ?? TEMPLATE_ASSUMPTIONS.ebitMarginBase,
    ebitMarginBull: margins?.bull ?? TEMPLATE_ASSUMPTIONS.ebitMarginBull,

    terminalGrowthRate,
    waccBear: wacc.bear,
    waccBase: wacc.base,
    waccBull: wacc.bull,

    currentDebtPct,
    projectionYears: PROJECTION_YEARS,
  };

  return { assumptions, derivedFromActuals: true, ungrounded };
}

/**
 * When an AI margin is treated as a bad generation rather than a thesis.
 *
 * Both conditions must hold, which is what makes this work across margin profiles:
 * the relative test catches a 15%-vs-31% substitution (52% off — the reported AAPL
 * bug), while the absolute floor stops a 4%→6% move on a thin-margin retailer from
 * being rejected for being proportionally large but immaterial.
 *
 * Deviations that clear this bar but still exceed EBIT_MARGIN_TOLERANCE are kept and
 * flagged — an analyst is entitled to a margin thesis, but not to an unexplained one.
 */
const AI_MARGIN_REJECT_RELATIVE = 0.40;
const AI_MARGIN_REJECT_ABSOLUTE = 0.05; // 500bps

/**
 * Assumptions that are *reported facts*, not forward-looking judgements.
 *
 * The AI is asked for a view on the future. It is not entitled to restate the balance
 * sheet it was shown. Only four of these were previously pinned, so a hallucinated
 * opening balance could pass straight through: it broke the projected balance-sheet
 * tie, and a fabricated non-zero `openingDebt` could satisfy the zero-debt validation
 * check on a company whose real filings the check was meant to compare against.
 *
 * These are always taken from the filings-derived baseline, and any AI attempt to
 * change one is reported as a rejection rather than silently dropped.
 */
const REPORTED_FACTS = [
  "sharesOutstanding",
  "netDebt",
  "currentDebtPct",
  "openingCash",
  "openingAR",
  "openingInventory",
  "openingAP",
  "openingDebt",
  "openingPPE",
  "openingEquity",
  "openingOtherAssets",
  "openingOtherLiabilities",
] as const;

export interface ReconcileResult {
  assumptions: DCFAssumptions;
  /** Fields where the AI value was discarded in favour of the baseline. */
  rejected: string[];
}

/**
 * Merge AI-proposed assumptions over the grounded baseline.
 *
 * The baseline wins on any field the AI omitted, returned as non-finite, or moved so
 * far from reported actuals that it is more likely a bad generation than a thesis.
 * Moderate deviations pass through — an analyst is allowed a margin-expansion view —
 * and are surfaced by `validateAssumptions` rather than silently overwritten.
 *
 * Rejections are returned, never swallowed. The previous behaviour discarded a failed
 * assumption call with no trace, which is how a generic 15% margin reached production.
 */
export function reconcileWithBaseline(
  baseline: DCFAssumptions,
  proposed: Partial<DCFAssumptions> | undefined | null,
  hist: FinancialPeriod[],
): ReconcileResult {
  const rejected: string[] = [];
  if (!proposed || typeof proposed !== "object") {
    return { assumptions: { ...baseline }, rejected: ["all — no AI assumptions returned"] };
  }

  const merged: DCFAssumptions = { ...baseline };
  const actualMargin = trailingEbitMargin(hist.filter((p) => p && p.revenue > 0));

  for (const [key, value] of Object.entries(proposed)) {
    const k = key as keyof DCFAssumptions;

    // Arrays: accept only if every element is a finite number.
    if (Array.isArray(baseline[k])) {
      if (Array.isArray(value) && value.length > 0 && value.every((v) => Number.isFinite(v))) {
        (merged as unknown as Record<string, unknown>)[key] = value;
      } else if (value !== undefined) {
        rejected.push(key);
      }
      continue;
    }

    if (typeof value !== "number" || !Number.isFinite(value)) {
      if (value !== undefined) rejected.push(key);
      continue;
    }

    // Margins must stay in the neighbourhood of reported actuals.
    const isMargin = k === "ebitMarginBear" || k === "ebitMarginBase" || k === "ebitMarginBull";
    if (isMargin && actualMargin !== null && Math.abs(actualMargin) > 1e-6) {
      const absGap = Math.abs(value - actualMargin);
      const relGap = absGap / Math.abs(actualMargin);
      if (relGap > AI_MARGIN_REJECT_RELATIVE && absGap > AI_MARGIN_REJECT_ABSOLUTE) {
        rejected.push(`${key} (${pctStr(value)} vs actual ${pctStr(actualMargin)})`);
        continue;
      }
    }

    (merged as unknown as Record<string, unknown>)[key] = value;
  }

  // Reported facts always win, and a discarded AI value is named rather than dropped.
  const proposedRaw = proposed as Record<string, unknown>;
  const mergedRaw = merged as unknown as Record<string, unknown>;
  const baselineRaw = baseline as unknown as Record<string, unknown>;
  for (const key of REPORTED_FACTS) {
    const want = proposedRaw[key];
    const truth = baselineRaw[key];
    if (typeof want === "number" && Number.isFinite(want)
        && typeof truth === "number" && Math.abs(want - truth) > 1e-9) {
      rejected.push(`${key} (reported balance-sheet fact — AI value discarded)`);
    }
    mergedRaw[key] = truth;
  }
  merged.projectionYears = PROJECTION_YEARS;

  return { assumptions: merged, rejected };
}

function pctStr(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}
