import { describe, expect, it } from "vitest";
import {
  EBIT_MARGIN_TOLERANCE,
  ratingIsTrustworthy,
  validateAssumptions,
} from "@/lib/assumptionValidation";
import { deriveBaselineAssumptions, trailingEbitMargin } from "@/lib/assumptionDefaults";
import { MATURE, period, withFacts } from "@/lib/__fixtures__/company";

const grounded = withFacts(deriveBaselineAssumptions(MATURE, { marketCapUsd: 120e9 }).assumptions);
const actualMargin = trailingEbitMargin(MATURE)!;

const fieldsOf = (ws: ReturnType<typeof validateAssumptions>) => ws.map((w) => w.field);
const criticals = (ws: ReturnType<typeof validateAssumptions>) =>
  ws.filter((w) => w.severity === "critical").map((w) => w.field);

describe("validateAssumptions — a clean model", () => {
  const warnings = validateAssumptions(grounded, MATURE);

  it("raises nothing critical on a filings-derived baseline", () => {
    expect(criticals(warnings)).toEqual([]);
  });

  it("allows the rating to be shown", () => {
    expect(ratingIsTrustworthy(warnings)).toBe(true);
  });
});

describe("validateAssumptions — margin against the filings", () => {
  it("flags a base margin far from the trailing actual", () => {
    // The reported failure: a generic 15% on a company earning twice that.
    const w = validateAssumptions({ ...grounded, ebitMarginBase: 0.15 }, MATURE);
    expect(criticals(w)).toContain("ebitMarginBase");
  });

  it("tolerates a move inside the documented band", () => {
    const inside = { ...grounded, ebitMarginBase: actualMargin + EBIT_MARGIN_TOLERANCE * 0.9 };
    expect(criticals(validateAssumptions(inside, MATURE))).not.toContain("ebitMarginBase");
  });

  it("flags a bull case below the company's own trailing margin", () => {
    const w = validateAssumptions({ ...grounded, ebitMarginBull: actualMargin - 0.01 }, MATURE);
    expect(criticals(w)).toContain("ebitMarginBull");
  });

  it("treats a model with no reported financials as unratable", () => {
    const w = validateAssumptions(grounded, []);
    expect(criticals(w)).toContain("historicalPeriods");
    expect(ratingIsTrustworthy(w)).toBe(false);
  });
});

describe("validateAssumptions — terminal value integrity", () => {
  it("flags terminal growth at or above bear WACC", () => {
    // projection.ts zeroes terminal value here, which removes most of the enterprise
    // value instead of erroring.
    const w = validateAssumptions({ ...grounded, terminalGrowthRate: grounded.waccBear }, MATURE);
    expect(criticals(w)).toContain("terminalGrowthRate");
  });

  it("warns when terminal growth outruns long-run GDP", () => {
    const w = validateAssumptions({ ...grounded, terminalGrowthRate: 0.045 }, MATURE);
    expect(fieldsOf(w)).toContain("terminalGrowthRate");
  });
});

describe("validateAssumptions — scenario ordering", () => {
  it("flags margins that are not bear <= base <= bull", () => {
    const w = validateAssumptions(
      { ...grounded, ebitMarginBear: 0.9, ebitMarginBase: 0.5, ebitMarginBull: 0.1 },
      MATURE,
    );
    expect(w.some((x) => x.label === "Scenario Ordering")).toBe(true);
  });

  it("flags WACC that is not bull <= base <= bear", () => {
    const w = validateAssumptions({ ...grounded, waccBull: 0.30 }, MATURE);
    expect(w.some((x) => x.label === "Scenario Ordering")).toBe(true);
  });
});

describe("validateAssumptions — balance-sheet inputs", () => {
  it("flags zero opening debt against a company that reports debt", () => {
    const w = validateAssumptions({ ...grounded, openingDebt: 0 }, MATURE);
    expect(criticals(w)).toContain("openingDebt");
  });

  it("does not flag zero opening debt for a debt-free company", () => {
    const debtFree = MATURE.map((p) => period(p.year, p.revenue, p.ebit, {
      shortTermDebt: 0, longTermDebt: 0,
    }));
    const w = validateAssumptions({ ...grounded, openingDebt: 0 }, debtFree);
    expect(criticals(w)).not.toContain("openingDebt");
  });

  it("flags a missing share count", () => {
    expect(criticals(validateAssumptions({ ...grounded, sharesOutstanding: 0 }, MATURE)))
      .toContain("sharesOutstanding");
  });
});

describe("ratingIsTrustworthy", () => {
  it("withholds the rating on any critical warning", () => {
    expect(ratingIsTrustworthy(validateAssumptions({ ...grounded, ebitMarginBase: 0.15 }, MATURE)))
      .toBe(false);
  });

  it("still shows the rating when only non-critical warnings are open", () => {
    const w = validateAssumptions({ ...grounded, terminalGrowthRate: 0.045 }, MATURE);
    expect(w.length).toBeGreaterThan(0);
    expect(criticals(w)).toEqual([]);
    expect(ratingIsTrustworthy(w)).toBe(true);
  });
});

describe("validateAssumptions — ordering", () => {
  it("sorts critical warnings first", () => {
    const w = validateAssumptions(
      { ...grounded, ebitMarginBase: 0.15, terminalGrowthRate: 0.045 },
      MATURE,
    );
    const severities = w.map((x) => x.severity);
    expect(severities.indexOf("critical")).toBeLessThan(severities.lastIndexOf("warning"));
  });
});
