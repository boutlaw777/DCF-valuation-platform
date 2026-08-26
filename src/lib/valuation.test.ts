import { describe, expect, it } from "vitest";
import { calcDCF } from "@/lib/projection";
import { deriveBaselineAssumptions } from "@/lib/assumptionDefaults";
import {
  ebitMarginFor,
  growthPathFor,
  ivpsOf,
  modelIVPS,
  modelValuation,
  scenarioIVPS,
  valuation,
  valuationWith,
  waccFor,
} from "@/lib/valuation";
import { GROWER, MATURE, model, withFacts } from "@/lib/__fixtures__/company";
import type { DCFAssumptions, FinancialPeriod, Scenario } from "@/types/model";

const SCENARIOS: Scenario[] = ["bear", "base", "bull"];

function baseline(hist: FinancialPeriod[]): DCFAssumptions {
  return withFacts(deriveBaselineAssumptions(hist, { marketCapUsd: 120e9 }).assumptions);
}

/**
 * The DCF that used to live, copy-pasted, in nine separate files: the model header,
 * the Coverage Universe, the executive summary, the memo, MD Interview, QC Review,
 * comps, the formula trace and the Excel export. Every copy omitted the
 * working-capital change from unlevered FCF while the engine included it.
 *
 * Kept here so the size of that gap stays visible rather than becoming folklore.
 */
function legacyQuickIVPS(a: DCFAssumptions, hist: FinancialPeriod[], scenario: Scenario): number {
  const growthRates = growthPathFor(a, scenario);
  const ebitMargin = ebitMarginFor(a, scenario);
  const wacc = waccFor(a, scenario);
  let rev = hist[0].revenue / 1e6;
  const fcfs: number[] = [];
  const pvFcfs: number[] = [];
  for (let yr = 1; yr <= a.projectionYears; yr++) {
    rev *= (1 + growthRates[yr - 1]);
    const nopat = rev * ebitMargin * (1 - a.taxRate);
    const fcf = nopat + rev * a.depreciationPct - rev * a.capexPct;
    fcfs.push(fcf);
    pvFcfs.push(fcf / Math.pow(1 + wacc, yr - 0.5));
  }
  if (wacc <= a.terminalGrowthRate) return 0;
  const tv = (fcfs[a.projectionYears - 1] * (1 + a.terminalGrowthRate)) / (wacc - a.terminalGrowthRate);
  const pvTV = tv / Math.pow(1 + wacc, a.projectionYears);
  const ev = pvFcfs.reduce((s, v) => s + v, 0) + pvTV;
  return (ev - a.netDebt - a.minorityInterest) / a.sharesOutstanding;
}

describe("valuation — single engine", () => {
  for (const hist of [MATURE, GROWER]) {
    const a = baseline(hist);
    for (const scenario of SCENARIOS) {
      it(`${scenario} matches calcDCF exactly (${hist[0].revenue === 60e9 && hist === MATURE ? "mature" : "grower"})`, () => {
        expect(ivpsOf(a, hist, scenario)).toBeCloseTo(calcDCF(a, hist, scenario).ivps, 10);
      });
    }
  }

  it("materially disagrees with the copies it replaced", () => {
    // Not a tolerance to relax: the old surfaces really were showing a different,
    // higher number than the Financials tab of the same model.
    const a = baseline(GROWER);
    const engine = ivpsOf(a, GROWER, "base")!;
    const legacy = legacyQuickIVPS(a, GROWER, "base");
    expect(legacy / engine - 1).toBeGreaterThan(0.30);
  });

  it("agrees more closely on a low-growth name, where working capital barely moves", () => {
    const a = baseline(MATURE);
    const engine = ivpsOf(a, MATURE, "base")!;
    const legacy = legacyQuickIVPS(a, MATURE, "base");
    expect(legacy / engine - 1).toBeLessThan(0.20);
  });
});

describe("valuation — refuses to invent a number", () => {
  const a = baseline(MATURE);

  it("returns null when terminal growth meets or exceeds WACC", () => {
    // calcDCF silently zeroes terminal value here, which deletes most of the
    // enterprise value and still renders as a price.
    expect(valuation({ ...a, terminalGrowthRate: a.waccBase }, MATURE, "base")).toBeNull();
    expect(valuation({ ...a, terminalGrowthRate: 0.20 }, MATURE, "base")).toBeNull();
  });

  it("returns null without a share count", () => {
    expect(valuation({ ...a, sharesOutstanding: 0 }, MATURE, "base")).toBeNull();
  });

  it("returns null without reported financials", () => {
    expect(valuation(a, [], "base")).toBeNull();
    expect(valuation(a, undefined, "base")).toBeNull();
  });

  it("returns null without assumptions", () => {
    expect(ivpsOf(null, MATURE, "base")).toBeNull();
  });

  it("returns a finite price for a growth path shorter than the horizon", () => {
    // The copies indexed past the end of the array and produced NaN.
    const short = { ...a, revenueGrowthBase: [0.10, 0.08, 0.06] };
    const v = ivpsOf(short, MATURE, "base");
    expect(v).not.toBeNull();
    expect(Number.isFinite(v!)).toBe(true);
    expect(Number.isNaN(legacyQuickIVPS(short, MATURE, "base"))).toBe(true);
  });
});

describe("valuation — model helpers", () => {
  const a = baseline(MATURE);
  const m = model(a, MATURE);

  it("modelIVPS and modelValuation agree", () => {
    expect(modelIVPS(m, "base")).toBeCloseTo(modelValuation(m, "base")!.ivps, 10);
  });

  it("defaults to the base case", () => {
    expect(modelIVPS(m)).toBeCloseTo(modelIVPS(m, "base")!, 10);
  });

  it("scenarioIVPS returns all three, correctly ordered", () => {
    const s = scenarioIVPS(m);
    expect(s.bear).toBeLessThanOrEqual(s.base!);
    expect(s.base).toBeLessThanOrEqual(s.bull!);
  });
});

describe("valuationWith — sensitivity overrides", () => {
  const m = model(baseline(MATURE), MATURE);

  it("a higher discount rate lowers the value", () => {
    const base = modelIVPS(m, "base")!;
    const bumped = valuationWith(m, { waccBase: m.assumptions.waccBase + 0.01 }, "base")!;
    expect(bumped.ivps).toBeLessThan(base);
  });

  it("a higher terminal growth rate raises the value", () => {
    const base = modelIVPS(m, "base")!;
    const bumped = valuationWith(m, { terminalGrowthRate: m.assumptions.terminalGrowthRate + 0.005 }, "base")!;
    expect(bumped.ivps).toBeGreaterThan(base);
  });

  it("a fatter margin raises the value", () => {
    const base = modelIVPS(m, "base")!;
    const bumped = valuationWith(m, { ebitMarginBase: m.assumptions.ebitMarginBase + 0.02 }, "base")!;
    expect(bumped.ivps).toBeGreaterThan(base);
  });

  it("returns null when an override breaks the model", () => {
    expect(valuationWith(m, { terminalGrowthRate: 0.5 }, "base")).toBeNull();
  });

  it("leaves the model untouched", () => {
    const before = m.assumptions.waccBase;
    valuationWith(m, { waccBase: 0.99 }, "base");
    expect(m.assumptions.waccBase).toBe(before);
  });
});

describe("scenario selectors", () => {
  const a = baseline(MATURE);

  it("bull discounts softest and bear hardest", () => {
    expect(waccFor(a, "bull")).toBeLessThanOrEqual(waccFor(a, "base"));
    expect(waccFor(a, "base")).toBeLessThanOrEqual(waccFor(a, "bear"));
  });

  it("margins run bear <= base <= bull", () => {
    expect(ebitMarginFor(a, "bear")).toBeLessThanOrEqual(ebitMarginFor(a, "base"));
    expect(ebitMarginFor(a, "base")).toBeLessThanOrEqual(ebitMarginFor(a, "bull"));
  });
});
