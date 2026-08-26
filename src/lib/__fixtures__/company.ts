/**
 * Test fixtures.
 *
 * Reported figures are in raw currency units (the shape the FMP loader produces);
 * assumptions and projections are in $M. Keeping that boundary explicit here is
 * deliberate — a unit slip between the two is the single easiest way to make every
 * number in this codebase quietly wrong.
 */

import type { DCFAssumptions, DCFModel, FinancialPeriod } from "@/types/model";

export interface PeriodOverrides extends Partial<FinancialPeriod> {
  grossMargin?: number;
}

/** One reported fiscal year, internally consistent by construction. */
export function period(
  year: number,
  revenue: number,
  ebit: number,
  o: PeriodOverrides = {},
): FinancialPeriod {
  const gm = o.grossMargin ?? 0.30;
  const grossProfit = revenue * gm;
  const cogs = revenue - grossProfit;
  const interestExpense = 0.4e9;
  const pretax = ebit - interestExpense;
  const taxExpense = pretax > 0 ? pretax * 0.25 : 0;

  const base: FinancialPeriod = {
    year,
    revenue,
    cogs,
    grossProfit,
    operatingExpenses: grossProfit - ebit,
    ebit,
    interestExpense,
    taxExpense,
    netIncome: pretax - taxExpense,
    cash: 6e9,
    accountsReceivable: revenue * 0.12,
    inventory: cogs * 0.18,
    totalCurrentAssets: revenue * 0.35,
    ppe: revenue * 0.30,
    totalAssets: revenue * 0.80,
    accountsPayable: cogs * 0.10,
    shortTermDebt: 2e9,
    totalCurrentLiabilities: revenue * 0.20,
    longTermDebt: 9e9,
    totalLiabilities: revenue * 0.45,
    equity: revenue * 0.35,
    depreciationAmortization: revenue * 0.035,
    capex: revenue * 0.05,
    changeInWorkingCapital: 0.3e9,
    operatingCashFlow: ebit * 0.9,
    freeCashFlow: ebit * 0.5,
  };

  const { grossMargin: _ignored, ...rest } = o;
  return { ...base, ...rest };
}

/** Working-capital heavy grower: ~20% revenue growth, 9% EBIT margin. Newest first. */
export const GROWER: FinancialPeriod[] = [
  period(2025, 60e9, 5.4e9),
  period(2024, 50e9, 4.4e9),
  period(2023, 41e9, 3.5e9),
  period(2022, 34e9, 2.9e9),
];

/** Mature, ~3% growth, steady margin. Newest first. */
export const MATURE: FinancialPeriod[] = [
  period(2025, 60e9, 6.0e9),
  period(2024, 58.3e9, 5.8e9),
  period(2023, 56.6e9, 5.6e9),
  period(2022, 55e9, 5.5e9),
];

/** Four years, two of them loss-making — the effective-tax-rate edge case. */
export const TWO_LOSS_YEARS: FinancialPeriod[] = [
  period(2025, 60e9, 6.0e9),
  period(2024, 55e9, 5.5e9),
  period(2023, 50e9, -1.0e9),
  period(2022, 45e9, -0.5e9),
];

/** Facts the app attaches after deriving a baseline. */
export const FACTS = {
  netDebt: 5000,          // $M
  sharesOutstanding: 1000, // millions
  minorityInterest: 0,
} as const;

export function withFacts(a: DCFAssumptions): DCFAssumptions {
  return { ...a, ...FACTS };
}

export function model(
  assumptions: DCFAssumptions,
  historicalPeriods: FinancialPeriod[],
  o: Partial<DCFModel> = {},
): DCFModel {
  return {
    id: "test-model",
    userId: "test-user",
    ticker: "TEST",
    companyName: "Test Corp",
    currency: "USD",
    currentPrice: 50,
    historicalPeriods,
    assumptions,
    assumptionSources: [],
    activeScenario: "base",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...o,
  };
}
