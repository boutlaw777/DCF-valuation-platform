/**
 * Single Source of Truth for Model Valuation
 *
 * Every surface that shows an intrinsic value — the model header, the Coverage
 * Universe rating, the executive summary, the investment memo, MD Interview, QC
 * Review, comps, the formula trace and the Excel export — routes through here.
 *
 * Background: each of those surfaces previously carried its own hand-rolled copy of
 * the DCF. All nine copies omitted the working-capital change from unlevered FCF,
 * while `calcDCF` (used by the Financials tab) included it. For a working-capital
 * heavy grower that is a ~40% valuation gap on the same saved model — comfortably
 * enough to move a name across the ±10% rating band. The copies also indexed
 * growth arrays without bounds, so a short AI growth path produced a NaN price.
 *
 * There is exactly one DCF now: `calcDCF` in lib/projection.ts. This module is the
 * guarded entry point to it.
 */

import { calcDCF, type DCFOutput } from "@/lib/projection";
import type { DCFAssumptions, DCFModel, FinancialPeriod, Scenario } from "@/types/model";

/** Discount rate for a scenario. Bull discounts softest, bear hardest. */
export function waccFor(a: DCFAssumptions, scenario: Scenario): number {
  return scenario === "bear" ? a.waccBear : scenario === "bull" ? a.waccBull : a.waccBase;
}

/** EBIT margin for a scenario. */
export function ebitMarginFor(a: DCFAssumptions, scenario: Scenario): number {
  return scenario === "bear" ? a.ebitMarginBear
    : scenario === "bull" ? a.ebitMarginBull
    : a.ebitMarginBase;
}

/** Revenue growth path for a scenario, as stored. May be shorter than projectionYears. */
export function growthPathFor(a: DCFAssumptions, scenario: Scenario): number[] {
  return scenario === "bear" ? a.revenueGrowthBear
    : scenario === "bull" ? a.revenueGrowthBull
    : a.revenueGrowthBase;
}

/**
 * Full DCF for a scenario, or null when the model cannot support one.
 *
 * Null rather than zero, and null rather than a number computed from broken inputs:
 * a screen showing "$0.00" reads as a valuation, and a rating derived from it looks
 * like a conclusion. Callers decide how to present "cannot value this".
 */
export function valuation(
  a: DCFAssumptions | undefined | null,
  hist: FinancialPeriod[] | undefined | null,
  scenario: Scenario = "base",
): DCFOutput | null {
  if (!a || !hist?.length) return null;
  if (!(a.sharesOutstanding > 0)) return null;
  if (!(a.projectionYears > 0)) return null;

  // Gordon growth is undefined at or below the discount rate. calcDCF zeroes terminal
  // value in that case, which silently deletes most of the enterprise value rather
  // than reporting a broken input; validateAssumptions flags it as critical.
  if (!(waccFor(a, scenario) > a.terminalGrowthRate)) return null;

  const out = calcDCF(a, hist, scenario);
  return Number.isFinite(out.ivps) ? out : null;
}

/** Intrinsic value per share for a scenario, or null when it cannot be computed. */
export function ivpsOf(
  a: DCFAssumptions | undefined | null,
  hist: FinancialPeriod[] | undefined | null,
  scenario: Scenario = "base",
): number | null {
  return valuation(a, hist, scenario)?.ivps ?? null;
}

/** Convenience wrapper for the common `model`-shaped call sites. */
export function modelValuation(model: DCFModel, scenario: Scenario = "base"): DCFOutput | null {
  return valuation(model.assumptions, model.historicalPeriods, scenario);
}

/** Convenience wrapper for the common `model`-shaped call sites. */
export function modelIVPS(model: DCFModel, scenario: Scenario = "base"): number | null {
  return modelValuation(model, scenario)?.ivps ?? null;
}

/** All three scenarios at once — what most summary surfaces actually want. */
export function scenarioIVPS(model: DCFModel): {
  bear: number | null; base: number | null; bull: number | null;
} {
  return {
    bear: modelIVPS(model, "bear"),
    base: modelIVPS(model, "base"),
    bull: modelIVPS(model, "bull"),
  };
}

/**
 * Re-run the valuation with some assumptions overridden. Used by the sensitivity
 * grids and the formula trace, which need "what if WACC were 1pp higher" without
 * mutating the model.
 */
export function valuationWith(
  model: DCFModel,
  overrides: Partial<DCFAssumptions>,
  scenario: Scenario = "base",
): DCFOutput | null {
  return valuation({ ...model.assumptions, ...overrides }, model.historicalPeriods, scenario);
}
