import { describe, expect, it } from "vitest";
import {
  deriveBaselineAssumptions,
  deriveEbitMargins,
  historicalRevenueCagr,
  reconcileWithBaseline,
  trailingEbitMargin,
} from "@/lib/assumptionDefaults";
import { GROWER, MATURE, period, withFacts } from "@/lib/__fixtures__/company";
import type { FinancialPeriod } from "@/types/model";

/**
 * The reported figures from the Aug 2026 client report: AAPL FY2025 operating income
 * $133.1B on revenue $416.2B — a 32.0% EBIT margin, against the 15.0% generic constant
 * the platform used to fall back to for every company when the assumption service
 * failed. That produced confident SELL ratings on companies earning twice that.
 */
const AAPL: FinancialPeriod[] = [
  period(2025, 416.2e9, 133.1e9, { grossMargin: 0.46 }),
  period(2024, 391.0e9, 123.2e9, { grossMargin: 0.46 }),
  period(2023, 383.3e9, 114.3e9, { grossMargin: 0.44 }),
];

describe("trailingEbitMargin", () => {
  it("anchors on the reported margin, not a generic constant", () => {
    const m = trailingEbitMargin(AAPL)!;
    expect(m).toBeGreaterThan(0.30);
    expect(m).toBeLessThan(0.33);
  });

  it("weights the most recent year heaviest", () => {
    const recentSpike = [
      period(2025, 100e9, 40e9),
      period(2024, 100e9, 10e9),
      period(2023, 100e9, 10e9),
    ];
    // Unweighted mean would be 20%. Recency weighting (50/30/20) gives 25%.
    expect(trailingEbitMargin(recentSpike)).toBeCloseTo(0.25, 4);
  });

  it("returns null with no usable history", () => {
    expect(trailingEbitMargin([])).toBeNull();
  });
});

describe("deriveEbitMargins", () => {
  it("spreads proportionally to the margin level", () => {
    const fat = deriveEbitMargins(AAPL)!;
    const thin = deriveEbitMargins([
      period(2025, 100e9, 4e9),
      period(2024, 98e9, 3.9e9),
      period(2023, 96e9, 3.8e9),
    ])!;
    // A fixed +/-5pt band is routine for a 32% software margin and catastrophic for a
    // 4% grocer, so the band has to scale with the level.
    expect(fat.base - fat.bear).toBeGreaterThan(thin.base - thin.bear);
  });

  it("keeps bear <= base <= bull", () => {
    const m = deriveEbitMargins(GROWER)!;
    expect(m.bear).toBeLessThanOrEqual(m.base);
    expect(m.base).toBeLessThanOrEqual(m.bull);
  });
});

describe("deriveBaselineAssumptions", () => {
  const { assumptions, derivedFromActuals, ungrounded } =
    deriveBaselineAssumptions(AAPL, { marketCapUsd: 3_000e9 });

  it("starts the base case at the reported margin, never at 15%", () => {
    expect(assumptions.ebitMarginBase).toBeCloseTo(trailingEbitMargin(AAPL)!, 6);
    expect(assumptions.ebitMarginBase).not.toBeCloseTo(0.15, 2);
  });

  it("puts the bull case above the trailing actual", () => {
    expect(assumptions.ebitMarginBull).toBeGreaterThan(trailingEbitMargin(AAPL)!);
  });

  it("keeps terminal growth below every scenario WACC", () => {
    expect(assumptions.terminalGrowthRate).toBeLessThan(assumptions.waccBull);
    expect(assumptions.terminalGrowthRate).toBeLessThan(assumptions.waccBase);
    expect(assumptions.terminalGrowthRate).toBeLessThan(assumptions.waccBear);
  });

  it("takes opening balances from the reported balance sheet", () => {
    const latest = AAPL[0];
    expect(assumptions.openingDebt)
      .toBeCloseTo((latest.shortTermDebt + latest.longTermDebt) / 1e6, 6);
    expect(assumptions.openingEquity).toBeCloseTo(latest.equity / 1e6, 6);
  });

  it("always flags WACC as an estimate", () => {
    expect(derivedFromActuals).toBe(true);
    expect(ungrounded.some((f) => f.startsWith("wacc"))).toBe(true);
  });

  it("fades growth toward the terminal rate rather than holding it flat", () => {
    const path = assumptions.revenueGrowthBase;
    expect(path[0]).toBeGreaterThan(path[path.length - 1]);
    expect(new Set(path).size).toBeGreaterThan(1);
  });

  it("marks a company with no usable financials as ungrounded", () => {
    const empty = deriveBaselineAssumptions([]);
    expect(empty.derivedFromActuals).toBe(false);
    expect(empty.ungrounded[0]).toContain("no reported financials");
  });
});

describe("historicalRevenueCagr", () => {
  it("computes CAGR across the full window, newest first", () => {
    expect(historicalRevenueCagr(MATURE)).toBeCloseTo(
      Math.pow(60 / 55, 1 / 3) - 1,
      4,
    );
  });

  it("returns null with fewer than two periods", () => {
    expect(historicalRevenueCagr([MATURE[0]])).toBeNull();
  });
});

describe("reconcileWithBaseline", () => {
  const baseline = withFacts(deriveBaselineAssumptions(AAPL, { marketCapUsd: 3_000e9 }).assumptions);

  it("rejects an AI margin that is nowhere near the reported actual", () => {
    // The exact reported failure: a generic 15% substituted onto a 32%-margin company.
    const { assumptions, rejected } = reconcileWithBaseline(
      baseline, { ebitMarginBase: 0.15 }, AAPL,
    );
    expect(assumptions.ebitMarginBase).toBeCloseTo(baseline.ebitMarginBase, 6);
    expect(rejected.some((r) => r.startsWith("ebitMarginBase"))).toBe(true);
  });

  it("lets a documented margin thesis through, for validation to flag", () => {
    // 32% -> 35% is a real view an analyst is entitled to hold. It survives here and
    // is surfaced by validateAssumptions rather than silently overwritten.
    const { assumptions, rejected } = reconcileWithBaseline(
      baseline, { ebitMarginBase: 0.35 }, AAPL,
    );
    expect(assumptions.ebitMarginBase).toBeCloseTo(0.35, 6);
    expect(rejected.some((r) => r.startsWith("ebitMarginBase"))).toBe(false);
  });

  it("does not reject a proportionally large but immaterial move on a thin margin", () => {
    const thin = [period(2025, 100e9, 4e9), period(2024, 98e9, 3.9e9)];
    const thinBase = withFacts(deriveBaselineAssumptions(thin).assumptions);
    const { assumptions } = reconcileWithBaseline(thinBase, { ebitMarginBase: 0.06 }, thin);
    expect(assumptions.ebitMarginBase).toBeCloseTo(0.06, 6);
  });

  it("never lets the AI restate a reported balance-sheet fact", () => {
    const { assumptions, rejected } = reconcileWithBaseline(
      baseline,
      {
        openingDebt: 1,
        openingCash: 2,
        openingEquity: 3,
        openingAR: 4,
        openingInventory: 5,
        openingAP: 6,
        openingPPE: 7,
        openingOtherAssets: 8,
        openingOtherLiabilities: 9,
        netDebt: 10,
        sharesOutstanding: 11,
      },
      AAPL,
    );
    for (const field of [
      "openingDebt", "openingCash", "openingEquity", "openingAR", "openingInventory",
      "openingAP", "openingPPE", "openingOtherAssets", "openingOtherLiabilities",
      "netDebt", "sharesOutstanding",
    ] as const) {
      expect(assumptions[field]).toBe(baseline[field]);
      expect(rejected.some((r) => r.startsWith(field))).toBe(true);
    }
  });

  it("reverts non-finite values instead of propagating NaN", () => {
    const { assumptions, rejected } = reconcileWithBaseline(
      baseline, { taxRate: NaN, capexPct: Infinity }, AAPL,
    );
    expect(assumptions.taxRate).toBe(baseline.taxRate);
    expect(assumptions.capexPct).toBe(baseline.capexPct);
    expect(rejected).toContain("taxRate");
    expect(rejected).toContain("capexPct");
  });

  it("reports a missing AI response rather than swallowing it", () => {
    const { assumptions, rejected } = reconcileWithBaseline(baseline, null, AAPL);
    expect(assumptions).toEqual(baseline);
    expect(rejected[0]).toContain("no AI assumptions returned");
  });

  it("rejects a growth path containing a non-number", () => {
    const { assumptions, rejected } = reconcileWithBaseline(
      baseline, { revenueGrowthBase: [0.1, NaN, 0.05, 0.04, 0.03] }, AAPL,
    );
    expect(assumptions.revenueGrowthBase).toEqual(baseline.revenueGrowthBase);
    expect(rejected).toContain("revenueGrowthBase");
  });
});
