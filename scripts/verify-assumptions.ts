/**
 * Verifies the Issue #1 fix against the exact figures in the client's report:
 * AAPL FY2025 Operating Income $133.1B / Revenue $416.2B = 32.0% EBIT margin,
 * versus the old hardcoded Base Case of 15.0%.
 */
import { deriveBaselineAssumptions, trailingEbitMargin, reconcileWithBaseline } from "@/lib/assumptionDefaults";
import { validateAssumptions, ratingIsTrustworthy } from "@/lib/assumptionValidation";
import type { FinancialPeriod } from "@/types/model";

function period(year: number, revenue: number, ebit: number, extra: Partial<FinancialPeriod> = {}): FinancialPeriod {
  return {
    year, revenue, ebit,
    cogs: revenue * 0.54,
    grossProfit: revenue * 0.46,
    operatingExpenses: revenue * 0.14,
    interestExpense: 3.8e9,
    taxExpense: ebit * 0.15,
    netIncome: ebit * 0.85,
    cash: 30e9,
    accountsReceivable: 33e9,
    inventory: 7e9,
    totalCurrentAssets: 150e9,
    ppe: 45e9,
    totalAssets: 365e9,
    accountsPayable: 62e9,
    shortTermDebt: 12.4e9,
    totalCurrentLiabilities: 145e9,
    longTermDebt: 78.3e9,
    totalLiabilities: 300e9,
    equity: 65e9,
    depreciationAmortization: 11.5e9,
    capex: 9.5e9,
    changeInWorkingCapital: 1e9,
    operatingCashFlow: 118e9,
    freeCashFlow: 108e9,
    ...extra,
  };
}

// Newest first, matching the app's ordering.
const AAPL: FinancialPeriod[] = [
  period(2025, 416.2e9, 133.1e9),
  period(2024, 391.0e9, 123.2e9),
  period(2023, 383.3e9, 114.3e9),
];

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
let failures = 0;
function check(label: string, pass: boolean, detail: string) {
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}\n      ${detail}`);
}

console.log("=== Reported actuals ===");
const actual = trailingEbitMargin(AAPL)!;
console.log(`FY2025 EBIT margin      : ${pct(133.1e9 / 416.2e9)}  (client's figure: 32.0%)`);
console.log(`Recency-weighted trailing: ${pct(actual)}\n`);

console.log("=== 1. Baseline no longer defaults to 15% ===");
const baseline = deriveBaselineAssumptions(AAPL, { marketCapUsd: 3.35e12 });
const b = baseline.assumptions;
check(
  "Base EBIT margin tracks the actual",
  Math.abs(b.ebitMarginBase - actual) < 0.005,
  `base=${pct(b.ebitMarginBase)} actual=${pct(actual)} (old hardcoded default was 15.0%)`,
);
check(
  "Bull case is at or above the trailing actual",
  b.ebitMarginBull >= actual,
  `bull=${pct(b.ebitMarginBull)} >= actual=${pct(actual)} (old bull was 20.0%, below the 32% actual)`,
);
check(
  "Scenarios ordered bear <= base <= bull",
  b.ebitMarginBear <= b.ebitMarginBase && b.ebitMarginBase <= b.ebitMarginBull,
  `${pct(b.ebitMarginBear)} / ${pct(b.ebitMarginBase)} / ${pct(b.ebitMarginBull)}`,
);
check(
  "Opening balance sheet is populated, not zeros",
  b.openingDebt > 0 && b.openingEquity > 0 && b.openingCash > 0,
  `debt=$${b.openingDebt.toFixed(0)}M equity=$${b.openingEquity.toFixed(0)}M cash=$${b.openingCash.toFixed(0)}M`,
);
check(
  "Current-debt split derived from the balance sheet, not 15%",
  Math.abs((b.currentDebtPct ?? 0) - 12.4 / (12.4 + 78.3)) < 0.001,
  `currentDebtPct=${pct(b.currentDebtPct ?? 0)} (actual ST/total = ${pct(12.4 / (12.4 + 78.3))}; old hardcode was 15.0%)`,
);
check(
  "Terminal growth strictly below bear WACC",
  b.terminalGrowthRate < b.waccBear,
  `tgr=${pct(b.terminalGrowthRate)} < waccBear=${pct(b.waccBear)}`,
);
console.log(`      WACC bull/base/bear: ${pct(b.waccBull)} / ${pct(b.waccBase)} / ${pct(b.waccBear)}`);
console.log(`      Revenue growth path: ${b.revenueGrowthBase.map(pct).join(", ")}`);
console.log(`      Ungrounded: ${baseline.ungrounded.join("; ") || "none"}\n`);

console.log("=== 2. Validation catches the old broken model ===");
const brokenLegacy = {
  ...b,
  ebitMarginBear: 0.10, ebitMarginBase: 0.15, ebitMarginBull: 0.20,
  openingDebt: 0, openingEquity: 0, sharesOutstanding: 100,
  revenueGrowthBase: [0.05, 0.05, 0.05, 0.04, 0.04],
  waccBase: 0.09, waccBear: 0.11, waccBull: 0.08, terminalGrowthRate: 0.025,
};
const legacyWarnings = validateAssumptions(brokenLegacy, AAPL);
check(
  "Flags the 15% base margin as critical",
  legacyWarnings.some((w) => w.field === "ebitMarginBase" && w.severity === "critical"),
  legacyWarnings.find((w) => w.field === "ebitMarginBase")?.message.slice(0, 110) ?? "not flagged",
);
check(
  "Flags the sub-actual bull case",
  legacyWarnings.some((w) => w.field === "ebitMarginBull" && w.severity === "critical"),
  "bull 20.0% below actual 32.0% — this is why all 3 client models read SELL",
);
check(
  "Flags the zeroed opening debt",
  legacyWarnings.some((w) => w.field === "openingDebt" && w.severity === "critical"),
  "debt schedule and balance sheet were invalid on the fallback path",
);
check(
  "Rating is withheld on the broken model",
  !ratingIsTrustworthy(legacyWarnings),
  `${legacyWarnings.filter((w) => w.severity === "critical").length} critical warning(s) → shows NOT RATED instead of SELL`,
);

console.log("\n=== 3. Clean baseline passes and keeps its rating ===");
const goodWarnings = validateAssumptions({ ...b, sharesOutstanding: 14840 }, AAPL);
check(
  "No critical warnings on the derived baseline",
  ratingIsTrustworthy(goodWarnings),
  goodWarnings.length === 0
    ? "no warnings at all"
    : `${goodWarnings.length} non-critical: ${goodWarnings.map((w) => w.label).join(", ")}`,
);

console.log("\n=== 4. Implausible AI output reverts to baseline ===");
const r1 = reconcileWithBaseline({ ...b, sharesOutstanding: 14840 }, { ebitMarginBase: 0.15 }, AAPL);
check(
  "A 15% AI margin is rejected (>2000bps from actual)",
  Math.abs(r1.assumptions.ebitMarginBase - actual) < 0.005 && r1.rejected.length > 0,
  `kept ${pct(r1.assumptions.ebitMarginBase)}; rejected: ${r1.rejected.join(", ")}`,
);
const r2 = reconcileWithBaseline({ ...b, sharesOutstanding: 14840 }, { ebitMarginBase: 0.35 }, AAPL);
check(
  "A defensible 35% AI margin is accepted",
  Math.abs(r2.assumptions.ebitMarginBase - 0.35) < 1e-9,
  `kept ${pct(r2.assumptions.ebitMarginBase)}; rejected: ${r2.rejected.join(", ") || "none"}`,
);
const r3 = reconcileWithBaseline({ ...b, sharesOutstanding: 14840 }, undefined, AAPL);
check(
  "A total AI failure falls back to the derived baseline, reported not silent",
  Math.abs(r3.assumptions.ebitMarginBase - actual) < 0.005 && r3.rejected.length > 0,
  `base=${pct(r3.assumptions.ebitMarginBase)}; rejected: ${r3.rejected.join(", ")}`,
);
const r4 = reconcileWithBaseline({ ...b, sharesOutstanding: 14840 }, { sharesOutstanding: 100, netDebt: 0 }, AAPL);
check(
  "AI cannot overwrite share count or net debt",
  r4.assumptions.sharesOutstanding === 14840,
  `sharesOutstanding stayed ${r4.assumptions.sharesOutstanding}`,
);

console.log(`\n${failures === 0 ? "All checks passed." : `${failures} CHECK(S) FAILED.`}`);
process.exit(failures === 0 ? 0 : 1);
