import { describe, expect, it } from "vitest";
import {
  calcDCF,
  deriveDriversFromHistory,
  openingNwc,
  projectThreeStatements,
} from "@/lib/projection";
import { deriveBaselineAssumptions } from "@/lib/assumptionDefaults";
import { GROWER, MATURE, TWO_LOSS_YEARS, period, withFacts } from "@/lib/__fixtures__/company";

const grounded = withFacts(deriveBaselineAssumptions(MATURE, { marketCapUsd: 120e9 }).assumptions);

describe("deriveDriversFromHistory — effective tax rate", () => {
  it("averages only over years where a rate is defined", () => {
    // Both profitable years in the fixture run at 25%. Averaging the two rates over
    // all four periods (the old behaviour) halved it to 12.5%, which understates tax,
    // overstates NOPAT, and overstates every valuation built on it.
    const { taxRate } = deriveDriversFromHistory(TWO_LOSS_YEARS);
    expect(taxRate).toBeCloseTo(0.25, 3);
  });

  it("falls back to 21% when no year is profitable", () => {
    const allLosses = TWO_LOSS_YEARS.map((p) => period(p.year, p.revenue, -1e9));
    expect(deriveDriversFromHistory(allLosses).taxRate).toBeCloseTo(0.21, 5);
  });

  it("caps the effective rate at 35%", () => {
    const overTaxed = [period(2025, 10e9, 2e9, { taxExpense: 1.5e9 })];
    expect(deriveDriversFromHistory(overTaxed).taxRate).toBeLessThanOrEqual(0.35);
  });
});

describe("deriveDriversFromHistory — working-capital days", () => {
  it("ignores periods with no COGS instead of poisoning the average", () => {
    // A 100% gross-margin year divides by zero. That used to turn the whole average
    // into Infinity and drop the company onto the generic 35/30-day fallbacks.
    const mixed = [
      period(2025, 10e9, 2e9, { grossMargin: 1.0 }),
      period(2024, 9e9, 1.8e9, { grossMargin: 0.30 }),
      period(2023, 8e9, 1.6e9, { grossMargin: 0.30 }),
    ];
    const d = deriveDriversFromHistory(mixed);
    expect(Number.isFinite(d.apDays!)).toBe(true);
    expect(d.apDays).not.toBe(35); // not the fallback
    expect(d.inventoryDays).not.toBe(30);
  });
});

describe("projectThreeStatements — losses", () => {
  // EBIT far below interest expense: the company is loss-making before tax.
  // Only income-statement drivers are stressed — the opening balance sheet is left
  // exactly as derived, so any imbalance below is the engine's, not the fixture's.
  const stressed = {
    ...grounded,
    ebitMarginBear: 0.001,
    interestRate: 0.06,
    dividendPctNI: 0.15,
    buybackPctNI: 0.10,
  };
  const y1 = projectThreeStatements(stressed, MATURE, "bear")[0];

  it("reports a loss rather than flooring pretax income at zero", () => {
    expect(y1.ebit - y1.interestExpense).toBeLessThan(0);
    expect(y1.ebt).toBeLessThan(0);
    expect(y1.netIncome).toBeLessThan(0);
  });

  it("charges no tax on a loss, and grants no carry-back benefit", () => {
    expect(y1.taxExpense).toBe(0);
    expect(y1.netIncome).toBeCloseTo(y1.ebt, 6);
  });

  it("pays no dividends or buybacks out of a loss", () => {
    expect(y1.dividends).toBe(0);
    expect(y1.buybacks).toBe(0);
  });

  it("lets equity erode in the bear case", () => {
    expect(y1.equity).toBeLessThan(stressed.openingEquity);
  });
});

describe("projectThreeStatements — balance sheet integrity", () => {
  for (const [label, hist] of [["grower", GROWER], ["mature", MATURE]] as const) {
    it(`ties every projected year (${label})`, () => {
      const a = withFacts(deriveBaselineAssumptions(hist, { marketCapUsd: 120e9 }).assumptions);
      for (const scenario of ["bear", "base", "bull"] as const) {
        for (const y of projectThreeStatements(a, hist, scenario)) {
          // Tolerance is relative to the size of the balance sheet, not absolute.
          expect(Math.abs(y.bsCheck) / y.totalAssets).toBeLessThan(1e-9);
        }
      }
    });
  }

  it("still ties when the projection runs at a loss", () => {
    const stressed = { ...grounded, ebitMarginBear: 0.001, interestRate: 0.06 };
    const years = projectThreeStatements(stressed, MATURE, "bear");
    expect(years[0].netIncome).toBeLessThan(0); // the scenario really is loss-making
    for (const y of years) {
      expect(Math.abs(y.bsCheck) / Math.abs(y.totalAssets)).toBeLessThan(1e-9);
    }
  });

  it("carries an unbalanced opening balance sheet straight through", () => {
    // Not a defect to fix here: the projection is an identity over its opening
    // balances, so garbage in stays garbage out. This is what validateAssumptions
    // exists to catch before a model is ever rated — the test pins the behaviour so
    // nobody 'fixes' it with a silent plug.
    const unbalanced = { ...grounded, openingDebt: grounded.openingDebt + 49_000 };
    const y1 = projectThreeStatements(unbalanced, MATURE, "base")[0];
    expect(Math.abs(y1.bsCheck)).toBeGreaterThan(48_000);
  });
});

describe("openingNwc", () => {
  it("uses the stored opening balances when they are populated", () => {
    expect(openingNwc(grounded, MATURE[0])).toBeCloseTo(
      grounded.openingAR + grounded.openingInventory - grounded.openingAP,
      6,
    );
  });

  it("falls back to the reported balance sheet when all three are zero", () => {
    // Models built before the balances were derived — and any AI response that
    // zeroed them — would otherwise absorb the entire working-capital balance as a
    // one-off year-1 outflow.
    const zeroed = { ...grounded, openingAR: 0, openingInventory: 0, openingAP: 0 };
    const latest = MATURE[0];
    const expected =
      (latest.accountsReceivable + latest.inventory - latest.accountsPayable) / 1e6;
    expect(openingNwc(zeroed, latest)).toBeCloseTo(expected, 6);
  });

  it("respects a genuinely zero working-capital position", () => {
    const flat = period(2025, 10e9, 2e9, { accountsReceivable: 0, inventory: 0, accountsPayable: 0 });
    const zeroed = { ...grounded, openingAR: 0, openingInventory: 0, openingAP: 0 };
    expect(openingNwc(zeroed, flat)).toBe(0);
  });
});

describe("calcDCF", () => {
  it("subtracts the working-capital change from unlevered FCF", () => {
    const out = calcDCF(grounded, MATURE, "base");
    for (const y of out.projectedYears) {
      expect(y.fcf).toBeCloseTo(
        y.ebit * (1 - grounded.taxRate) + y.da - y.capex - y.nwcChange,
        6,
      );
    }
  });

  it("orders bear <= base <= bull", () => {
    const bear = calcDCF(grounded, MATURE, "bear").ivps;
    const base = calcDCF(grounded, MATURE, "base").ivps;
    const bull = calcDCF(grounded, MATURE, "bull").ivps;
    expect(bear).toBeLessThanOrEqual(base);
    expect(base).toBeLessThanOrEqual(bull);
  });

  it("pads a growth path shorter than the projection horizon", () => {
    const short = { ...grounded, revenueGrowthBase: [0.10, 0.08, 0.06] };
    const years = projectThreeStatements(short, MATURE, "base");
    expect(years).toHaveLength(short.projectionYears);
    expect(years.every((y) => Number.isFinite(y.revenue))).toBe(true);
    expect(years[4].revenueGrowth).toBeCloseTo(0.06, 6);
  });
});

describe("projectThreeStatements — models saved before fields existed", () => {
  /**
   * Real stored models predate the opening balance-sheet assumptions entirely and
   * carry them as undefined. Once every surface was routed through this engine, an
   * undefined opening balance would have propagated as NaN into the headline price.
   */
  const legacy = {
    ...grounded,
    openingDebt: undefined,
    openingCash: undefined,
    openingAR: undefined,
    openingInventory: undefined,
    openingAP: undefined,
    openingPPE: undefined,
    openingEquity: undefined,
    openingOtherAssets: undefined,
    openingOtherLiabilities: undefined,
    arDays: undefined,
    apDays: undefined,
    inventoryDays: undefined,
    interestRate: undefined,
  } as unknown as typeof grounded;

  it("produces finite figures throughout", () => {
    for (const y of projectThreeStatements(legacy, MATURE, "base")) {
      for (const [key, value] of Object.entries(y)) {
        if (typeof value === "number") {
          expect(Number.isFinite(value), `${key} is not finite`).toBe(true);
        }
      }
    }
  });

  it("values the same as a freshly derived model", () => {
    expect(calcDCF(legacy, MATURE, "base").ivps)
      .toBeCloseTo(calcDCF(grounded, MATURE, "base").ivps, 6);
  });

  it("still ties the balance sheet", () => {
    for (const y of projectThreeStatements(legacy, MATURE, "base")) {
      expect(Math.abs(y.bsCheck) / y.totalAssets).toBeLessThan(1e-9);
    }
  });

  it("does not mutate the caller's assumptions", () => {
    const before = JSON.stringify(legacy);
    projectThreeStatements(legacy, MATURE, "base");
    expect(JSON.stringify(legacy)).toBe(before);
  });
});
