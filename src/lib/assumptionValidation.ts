/**
 * Assumption Validation
 *
 * Catches the class of failure where a model is internally consistent, renders a
 * confident number, and is quietly built on inputs that contradict the company's
 * own reported financials.
 *
 * This runs *derived*, at render time, from `assumptions` + `historicalPeriods` —
 * it is deliberately not a stored flag. That means it also catches models created
 * before this check existed, which is exactly where the known-bad models live.
 */

import type { DCFAssumptions, FinancialPeriod } from "@/types/model";
import { trailingEbitMargin, historicalRevenueCagr } from "@/lib/assumptionDefaults";

export type WarningSeverity = "critical" | "warning" | "info";

export interface AssumptionWarning {
  field: string;
  label: string;
  severity: WarningSeverity;
  message: string;
  /** Present where there is a concrete actual to compare against. */
  modelValue?: number;
  actualValue?: number;
}

/**
 * Deviation beyond this many percentage points from the trailing actual margin is
 * treated as critical unless an analyst has documented why.
 *
 * 500bps is wide enough to allow a genuine margin-expansion or -compression thesis,
 * narrow enough to catch a generic default landing on a company it doesn't fit.
 */
export const EBIT_MARGIN_TOLERANCE = 0.05;

/** Growth assumptions more than this far above trailing CAGR get flagged. */
const GROWTH_TOLERANCE = 0.15;

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

export function validateAssumptions(
  a: DCFAssumptions,
  hist: FinancialPeriod[],
): AssumptionWarning[] {
  const out: AssumptionWarning[] = [];
  const usable = (hist ?? []).filter((p) => p && p.revenue > 0);

  // ── 1. Base-case EBIT margin vs trailing actual ──────────────────────────
  // This is the check that would have caught the AAPL 15%-vs-32% case.
  const actualMargin = usable.length ? trailingEbitMargin(usable) : null;
  if (actualMargin !== null) {
    const gap = a.ebitMarginBase - actualMargin;
    if (Math.abs(gap) > EBIT_MARGIN_TOLERANCE) {
      out.push({
        field: "ebitMarginBase",
        label: "Base EBIT Margin",
        severity: "critical",
        modelValue: a.ebitMarginBase,
        actualValue: actualMargin,
        message:
          `Base case uses ${pct(a.ebitMarginBase)} against a trailing actual of ` +
          `${pct(actualMargin)} (${gap > 0 ? "+" : ""}${(gap * 100).toFixed(1)}pts). ` +
          `Valuation and rating are unreliable until this is reconciled or the ` +
          `expansion/compression thesis is documented.`,
      });
    }

    // The bull case sitting below the company's own trailing margin is almost
    // always a defaults bug rather than a deliberate view.
    if (a.ebitMarginBull < actualMargin) {
      out.push({
        field: "ebitMarginBull",
        label: "Bull EBIT Margin",
        severity: "critical",
        modelValue: a.ebitMarginBull,
        actualValue: actualMargin,
        message:
          `Bull case margin (${pct(a.ebitMarginBull)}) is below the trailing actual ` +
          `(${pct(actualMargin)}), so even the optimistic scenario assumes margin ` +
          `decline. Check whether assumptions were sourced at all.`,
      });
    }
  } else if (usable.length === 0) {
    out.push({
      field: "historicalPeriods",
      label: "Reported Financials",
      severity: "critical",
      message:
        "No reported financials are attached to this model, so no assumption can be " +
        "checked against actuals. Treat outputs as a template, not a valuation.",
    });
  }

  // ── 2. Scenario ordering ─────────────────────────────────────────────────
  if (!(a.ebitMarginBear <= a.ebitMarginBase && a.ebitMarginBase <= a.ebitMarginBull)) {
    out.push({
      field: "ebitMarginBase",
      label: "Scenario Ordering",
      severity: "warning",
      message:
        `EBIT margins are not ordered bear ≤ base ≤ bull ` +
        `(${pct(a.ebitMarginBear)} / ${pct(a.ebitMarginBase)} / ${pct(a.ebitMarginBull)}).`,
    });
  }
  if (!(a.waccBull <= a.waccBase && a.waccBase <= a.waccBear)) {
    out.push({
      field: "waccBase",
      label: "Scenario Ordering",
      severity: "warning",
      message:
        `WACC is not ordered bull ≤ base ≤ bear ` +
        `(${pct(a.waccBull)} / ${pct(a.waccBase)} / ${pct(a.waccBear)}).`,
    });
  }

  // ── 3. Terminal value integrity ──────────────────────────────────────────
  // projection.ts zeroes terminal value when WACC <= TGR, which silently removes
  // most of the enterprise value instead of erroring.
  if (a.terminalGrowthRate >= a.waccBear) {
    out.push({
      field: "terminalGrowthRate",
      label: "Terminal Growth vs WACC",
      severity: "critical",
      modelValue: a.terminalGrowthRate,
      actualValue: a.waccBear,
      message:
        `Terminal growth (${pct(a.terminalGrowthRate)}) is at or above bear-case WACC ` +
        `(${pct(a.waccBear)}). Terminal value collapses to zero in that scenario, ` +
        `understating value rather than reporting an error.`,
    });
  }
  if (a.terminalGrowthRate > 0.04) {
    out.push({
      field: "terminalGrowthRate",
      label: "Terminal Growth",
      severity: "warning",
      modelValue: a.terminalGrowthRate,
      message:
        `Terminal growth of ${pct(a.terminalGrowthRate)} exceeds long-run nominal GDP. ` +
        `This assumes the company outgrows the economy in perpetuity.`,
    });
  }

  // ── 4. Revenue growth vs history ─────────────────────────────────────────
  const cagr = usable.length ? historicalRevenueCagr(usable) : null;
  if (cagr !== null && a.revenueGrowthBase.length > 0) {
    const yr1 = a.revenueGrowthBase[0];
    if (yr1 - cagr > GROWTH_TOLERANCE) {
      out.push({
        field: "revenueGrowthBase",
        label: "Year-1 Revenue Growth",
        severity: "warning",
        modelValue: yr1,
        actualValue: cagr,
        message:
          `Year-1 growth of ${pct(yr1)} is well above the trailing CAGR of ${pct(cagr)}. ` +
          `Acceptable with a documented catalyst, otherwise likely unsourced.`,
      });
    }
  }

  // ── 5. Balance-sheet inputs that make the linked statements meaningless ──
  const latest = usable[0];
  if (latest) {
    const actualDebt = ((latest.shortTermDebt ?? 0) + (latest.longTermDebt ?? 0)) / 1e6;
    if (actualDebt > 0 && a.openingDebt === 0) {
      out.push({
        field: "openingDebt",
        label: "Opening Debt",
        severity: "critical",
        modelValue: 0,
        actualValue: actualDebt,
        message:
          `Opening debt is zero but the company reports $${actualDebt.toFixed(0)}M. ` +
          `The debt schedule, interest expense and balance sheet are all invalid.`,
      });
    }
    if ((latest.equity ?? 0) > 0 && a.openingEquity === 0) {
      out.push({
        field: "openingEquity",
        label: "Opening Equity",
        severity: "warning",
        message:
          "Opening equity is zero but the company reports positive book equity. " +
          "The projected balance sheet will not tie.",
      });
    }
  }

  if (!a.sharesOutstanding || a.sharesOutstanding <= 0) {
    out.push({
      field: "sharesOutstanding",
      label: "Shares Outstanding",
      severity: "critical",
      message: "Shares outstanding is zero or missing, so per-share value cannot be computed.",
    });
  }

  const order: Record<WarningSeverity, number> = { critical: 0, warning: 1, info: 2 };
  return out.sort((x, y) => order[x.severity] - order[y.severity]);
}

/**
 * Whether a Buy/Hold/Sell rating should be shown at all.
 *
 * A rating on top of assumptions that contradict reported financials is worse than
 * no rating: it looks like a conclusion when it is an artifact.
 */
export function ratingIsTrustworthy(warnings: AssumptionWarning[]): boolean {
  return !warnings.some((w) => w.severity === "critical");
}
