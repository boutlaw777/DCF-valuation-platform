/**
 * Linked Three-Statement Projection Engine
 *
 * Revenue → Income Statement → Working Capital Schedule → PP&E Roll-forward
 * → Debt Schedule → Balance Sheet → Cash Flow Statement → Free Cash Flow → DCF
 *
 * Every line is derived. Nothing is a black box.
 */

import type { DCFAssumptions, FinancialPeriod } from "@/types/model";

export interface ProjectedYear {
  year: number;
  isProjected: true;

  // Income Statement
  revenue: number;
  revenueGrowth: number;
  cogs: number;
  grossProfit: number;
  grossMargin: number;
  da: number;
  ebitda: number;
  ebitdaMargin: number;
  ebit: number;
  ebitMargin: number;
  interestExpense: number;
  ebt: number;
  taxExpense: number;
  netIncome: number;
  netMargin: number;
  eps: number;

  // Working Capital Schedule
  accountsReceivable: number;
  inventory: number;
  accountsPayable: number;
  nwc: number;         // net working capital = AR + Inv - AP
  nwcChange: number;   // increase = cash outflow

  // PP&E Roll-forward
  openingPPE: number;
  capex: number;
  closingPPE: number;

  // Debt Schedule
  openingDebt: number;
  newDebt: number;
  debtRepayment: number;
  closingDebt: number;

  // Cash Flow Statement
  // Operating
  cfo: number;
  // Investing
  cfi: number;
  // Financing
  dividends: number;
  buybacks: number;
  cff: number;
  // Net
  netCashChange: number;
  openingCash: number;
  closingCash: number;

  // Free Cash Flow (for DCF)
  fcf: number;         // NOPAT + D&A - CapEx (unlevered, for DCF)
  leveredFCF: number;  // CFO - CapEx (levered, actual)

  // Balance Sheet
  cash: number;
  totalCurrentAssets: number;
  ppe: number;
  totalAssets: number;
  shortTermDebt: number;
  totalCurrentLiabilities: number;
  longTermDebt: number;
  totalLiabilities: number;
  retainedEarningsAdd: number;
  equity: number;
  totalLiabilitiesAndEquity: number;
  bsCheck: number; // should be ~0; Assets - (Liabilities + Equity)
}

export interface DCFOutput {
  scenario: "bear" | "base" | "bull";
  projectedYears: ProjectedYear[];
  pvFcfs: number[];
  terminalValue: number;
  pvTerminalValue: number;
  enterpriseValue: number;
  equityValue: number;
  ivps: number;
  tvPctOfEV: number;
  sumPvFcf: number;
}

function deriveGrowthRates(a: DCFAssumptions, scenario: "bear" | "base" | "bull"): number[] {
  return scenario === "bear" ? a.revenueGrowthBear
    : scenario === "bull" ? a.revenueGrowthBull
    : a.revenueGrowthBase;
}

function deriveEbitMargin(a: DCFAssumptions, scenario: "bear" | "base" | "bull"): number {
  return scenario === "bear" ? a.ebitMarginBear
    : scenario === "bull" ? a.ebitMarginBull
    : a.ebitMarginBase;
}

function deriveWACC(a: DCFAssumptions, scenario: "bear" | "base" | "bull"): number {
  return scenario === "bear" ? a.waccBear
    : scenario === "bull" ? a.waccBull
    : a.waccBase;
}

/**
 * Opening net working capital.
 *
 * Normally this comes straight from the stored opening balances, which
 * deriveDriversFromHistory populates from the latest reported balance sheet. Some
 * models predate that — and the AI assumption service is permitted to return
 * opening balances — so all three can arrive as zero against a company that plainly
 * reports receivables, inventory and payables.
 *
 * Left unguarded that makes year 1 absorb the company's entire working-capital
 * balance as a one-off cash outflow, which understates the valuation badly. Fall
 * back to the reported balance sheet instead, and only when every component is zero
 * (an all-zero opening set is missing data; a genuinely zero one is not).
 */
export function openingNwc(a: DCFAssumptions, latest: FinancialPeriod): number {
  const parts = [a.openingAR, a.openingInventory, a.openingAP];
  const usable = parts.every((v) => Number.isFinite(v));
  if (usable && parts.some((v) => v !== 0)) {
    return a.openingAR + a.openingInventory - a.openingAP;
  }

  const reported =
    ((latest?.accountsReceivable ?? 0) + (latest?.inventory ?? 0) - (latest?.accountsPayable ?? 0)) / 1e6;
  if (Number.isFinite(reported)) return reported;
  return usable ? a.openingAR + a.openingInventory - a.openingAP : 0;
}

/**
 * Fill any driver that is missing or non-finite from what the filings imply.
 *
 * Models saved before a field existed store it as `undefined`, and `undefined`
 * propagates as NaN through the entire projection — the debt schedule, interest,
 * net income, the balance sheet, and (once every surface was routed through this
 * engine) the headline price itself. Real stored models predate the opening
 * balance-sheet fields entirely, so this is not a hypothetical.
 *
 * Falling back to the reported financials is the same rule the baseline uses, so a
 * legacy model behaves as though it had been derived today — never as NaN, and never
 * as a silent zero.
 */
function resolveAssumptions(a: DCFAssumptions, hist: FinancialPeriod[]): DCFAssumptions {
  const derived = deriveDriversFromHistory(hist) as Record<string, unknown>;
  const out = { ...a } as unknown as Record<string, unknown>;

  let patched = false;
  for (const [key, fallback] of Object.entries(derived)) {
    const current = out[key];
    if (typeof current !== "number" || !Number.isFinite(current)) {
      out[key] = fallback;
      patched = true;
    }
  }
  return patched ? (out as unknown as DCFAssumptions) : a;
}

export function projectThreeStatements(
  rawAssumptions: DCFAssumptions,
  hist: FinancialPeriod[],
  scenario: "bear" | "base" | "bull" = "base"
): ProjectedYear[] {
  const latest = hist[0];
  const a = resolveAssumptions(rawAssumptions, hist);
  const growthRates = deriveGrowthRates(a, scenario);
  const ebitMargin = deriveEbitMargin(a, scenario);
  const grossMarginHist = latest.grossProfit / latest.revenue;

  const years: ProjectedYear[] = [];

  // Opening balances from latest historical
  let prevRevenue = latest.revenue / 1e6;
  let prevPPE = a.openingPPE;
  let prevDebt = a.openingDebt;
  let prevCash = a.openingCash;
  let prevNWC = openingNwc(a, latest);
  let prevEquity = a.openingEquity;

  for (let i = 0; i < a.projectionYears; i++) {
    const yr = latest.year + i + 1;
    const g = growthRates[i] ?? growthRates[growthRates.length - 1];

    // ── Income Statement ──────────────────────────────────────────
    const revenue = prevRevenue * (1 + g);
    const cogs = revenue * (1 - grossMarginHist);
    const grossProfit = revenue - cogs;
    const da = revenue * a.depreciationPct;
    const ebit = revenue * ebitMargin;
    const ebitda = ebit + da;

    // Debt schedule (interest on average debt)
    const newDebt = revenue * a.capexPct * a.newDebtPct;
    const debtRepayment = prevDebt * a.debtRepaymentPct;
    const closingDebt = prevDebt + newDebt - debtRepayment;
    const avgDebt = (prevDebt + closingDebt) / 2;
    const interestExpense = avgDebt * a.interestRate;

    // Pretax income is allowed to be negative. Flooring it at zero made the bear
    // case structurally incapable of showing a loss: net income stayed at zero,
    // equity never eroded and cash never drained — which is the whole thing a bear
    // case exists to model. Tax is charged only on positive pretax income; no
    // carry-back benefit is assumed, so a loss year simply pays nothing.
    const ebt = ebit - interestExpense;
    const taxExpense = ebt > 0 ? ebt * a.taxRate : 0;
    const netIncome = ebt - taxExpense;
    const eps = a.sharesOutstanding > 0 ? netIncome / a.sharesOutstanding : 0;

    // ── Working Capital Schedule ──────────────────────────────────
    const ar = (revenue / 365) * a.arDays;
    const inv = (cogs / 365) * a.inventoryDays;
    const ap = (cogs / 365) * a.apDays;
    const nwc = ar + inv - ap;
    const nwcChange = nwc - prevNWC; // positive = cash outflow

    // ── PP&E Roll-forward ─────────────────────────────────────────
    const capex = revenue * a.capexPct;
    const closingPPE = prevPPE + capex - da;

    // ── Cash Flow Statement ───────────────────────────────────────
    // Operating
    const cfo = netIncome + da - nwcChange;
    // Investing
    const cfi = -capex;
    // Financing
    // Payout ratios apply to earnings, not to losses. Without this guard a loss year
    // produced negative dividends and buybacks, i.e. cash flowing *in* from
    // shareholders, and quietly propped up the balance sheet in the bear case.
    const dividends = netIncome > 0 ? netIncome * a.dividendPctNI : 0;
    const buybacks = netIncome > 0 ? netIncome * a.buybackPctNI : 0;
    const cff = newDebt - debtRepayment - dividends - buybacks;
    const netCashChange = cfo + cfi + cff;
    const closingCash = prevCash + netCashChange;

    // ── Free Cash Flow (for DCF) ──────────────────────────────────
    // Unlevered FCF = NOPAT + D&A - CapEx - NWC change
    // Consistent with the income statement above: a negative EBIT is carried at full
    // value rather than being softened by a tax shield the company cannot yet use.
    const nopat = ebit > 0 ? ebit * (1 - a.taxRate) : ebit;
    const fcf = nopat + da - capex - nwcChange;
    const leveredFCF = cfo - capex;

    // ── Balance Sheet ─────────────────────────────────────────────
    const cash = closingCash;
    const totalCurrentAssets = cash + ar + inv;
    const ppe = closingPPE;
    const otherAssets = a.openingOtherAssets; // held flat (simplification)
    const totalAssets = totalCurrentAssets + ppe + otherAssets;

    // Current/non-current split comes from the company's own balance sheet.
    // Falls back to 15% only for models stored before this was derived.
    const currentDebtPct = a.currentDebtPct ?? 0.15;
    const shortTermDebt = closingDebt * currentDebtPct;
    const longTermDebt = closingDebt * (1 - currentDebtPct);
    const totalCurrentLiabilities = ap + shortTermDebt;
    const otherLiabilities = a.openingOtherLiabilities;
    const totalLiabilities = totalCurrentLiabilities + longTermDebt + otherLiabilities;

    // Equity = prev equity + NI - dividends - buybacks
    const retainedEarningsAdd = netIncome - dividends - buybacks;
    const equity = prevEquity + retainedEarningsAdd;
    const totalLiabilitiesAndEquity = totalLiabilities + equity;
    const bsCheck = totalAssets - totalLiabilitiesAndEquity;

    years.push({
      year: yr,
      isProjected: true,
      revenue,
      revenueGrowth: g,
      cogs,
      grossProfit,
      grossMargin: grossProfit / revenue,
      da,
      ebitda,
      ebitdaMargin: ebitda / revenue,
      ebit,
      ebitMargin: ebit / revenue,
      interestExpense,
      ebt,
      taxExpense,
      netIncome,
      netMargin: netIncome / revenue,
      eps,
      accountsReceivable: ar,
      inventory: inv,
      accountsPayable: ap,
      nwc,
      nwcChange,
      openingPPE: prevPPE,
      capex,
      closingPPE,
      openingDebt: prevDebt,
      newDebt,
      debtRepayment,
      closingDebt,
      cfo,
      cfi,
      dividends,
      buybacks,
      cff,
      netCashChange,
      openingCash: prevCash,
      closingCash,
      fcf,
      leveredFCF,
      cash,
      totalCurrentAssets,
      ppe: closingPPE,
      totalAssets,
      shortTermDebt,
      totalCurrentLiabilities,
      longTermDebt,
      totalLiabilities,
      retainedEarningsAdd,
      equity,
      totalLiabilitiesAndEquity,
      bsCheck,
    });

    // Roll forward
    prevRevenue = revenue;
    prevPPE = closingPPE;
    prevDebt = closingDebt;
    prevCash = closingCash;
    prevNWC = nwc;
    prevEquity = equity;
  }

  return years;
}

export function calcDCF(
  a: DCFAssumptions,
  hist: FinancialPeriod[],
  scenario: "bear" | "base" | "bull" = "base"
): DCFOutput {
  const wacc = deriveWACC(a, scenario);
  const projectedYears = projectThreeStatements(a, hist, scenario);

  const pvFcfs = projectedYears.map((y, i) =>
    y.fcf / Math.pow(1 + wacc, i + 0.5) // mid-year convention
  );

  const lastFCF = projectedYears[projectedYears.length - 1].fcf;
  const terminalValue = wacc > a.terminalGrowthRate
    ? (lastFCF * (1 + a.terminalGrowthRate)) / (wacc - a.terminalGrowthRate)
    : 0;
  const pvTerminalValue = terminalValue / Math.pow(1 + wacc, a.projectionYears);

  const sumPvFcf = pvFcfs.reduce((s, v) => s + v, 0);
  const enterpriseValue = sumPvFcf + pvTerminalValue;
  const equityValue = enterpriseValue - a.netDebt - a.minorityInterest;
  const ivps = a.sharesOutstanding > 0 ? equityValue / a.sharesOutstanding : 0;

  return {
    scenario,
    projectedYears,
    pvFcfs,
    terminalValue,
    pvTerminalValue,
    enterpriseValue,
    equityValue,
    ivps,
    tvPctOfEV: enterpriseValue > 0 ? pvTerminalValue / enterpriseValue : 0,
    sumPvFcf,
  };
}

// Auto-derive all drivers from historical financial data
export function deriveDriversFromHistory(hist: FinancialPeriod[]): Partial<DCFAssumptions> {
  const latest = hist[0];

  // WC Days — averaged only over periods where the denominator is meaningful.
  //
  // AP and inventory days divide by COGS, which is zero for a company reporting a
  // 100% gross margin. One such period turned the whole average into Infinity and
  // silently dropped the company onto the generic 35/30-day fallbacks.
  const mean = (xs: number[], fallback: number) =>
    xs.length > 0 ? xs.reduce((s, v) => s + v, 0) / xs.length : fallback;

  const cogsOf = (p: FinancialPeriod) => p.revenue - p.grossProfit;

  const avgARDays = mean(
    hist.filter((p) => p.revenue > 0).map((p) => (p.accountsReceivable ?? 0) / (p.revenue / 365)),
    NaN,
  );
  const avgAPDays = mean(
    hist.filter((p) => cogsOf(p) > 0).map((p) => (p.accountsPayable ?? 0) / (cogsOf(p) / 365)),
    NaN,
  );
  const avgInvDays = mean(
    hist.filter((p) => cogsOf(p) > 0).map((p) => (p.inventory ?? 0) / (cogsOf(p) / 365)),
    NaN,
  );

  // CapEx and D&A as % of revenue
  const withRevenue = hist.filter((p) => p.revenue > 0);
  const avgCapexPct = mean(withRevenue.map((p) => Math.abs(p.capex ?? 0) / p.revenue), NaN);
  const avgDAPct = mean(withRevenue.map((p) => (p.depreciationAmortization ?? 0) / p.revenue), NaN);

  // Effective tax rate, averaged over the years where one is actually defined.
  //
  // This previously summed only the profitable years but still divided by the full
  // period count, so a company with two loss years in four had its effective rate
  // halved — 25% became 12.5%. That understates tax, overstates NOPAT, and overstates
  // every valuation built on it, on exactly the volatile names where it is hardest
  // to spot.
  const taxableYears = hist.filter((p) => p.ebit - (p.interestExpense ?? 0) > 0);
  const avgTaxRate = taxableYears.length > 0
    ? taxableYears.reduce((s, p) => s + (p.taxExpense ?? 0) / (p.ebit - (p.interestExpense ?? 0)), 0)
      / taxableYears.length
    : NaN;

  // Interest rate from history
  const latestDebt = (latest.shortTermDebt ?? 0) + (latest.longTermDebt ?? 0);
  const avgInterestRate = latestDebt > 0
    ? Math.abs(latest.interestExpense ?? 0) / latestDebt
    : 0.05;

  // Current portion of debt, from the reported balance-sheet split
  const currentDebtShare = latestDebt > 0
    ? (latest.shortTermDebt ?? 0) / latestDebt
    : 0.15;

  return {
    currentDebtPct: isFinite(currentDebtShare)
      ? Math.min(1, Math.max(0, currentDebtShare))
      : 0.15,
    arDays: isFinite(avgARDays) && avgARDays > 0 ? Math.round(avgARDays) : 45,
    apDays: isFinite(avgAPDays) && avgAPDays > 0 ? Math.round(avgAPDays) : 35,
    inventoryDays: isFinite(avgInvDays) && avgInvDays > 0 ? Math.round(avgInvDays) : 30,
    capexPct: isFinite(avgCapexPct) && avgCapexPct > 0 ? avgCapexPct : 0.04,
    depreciationPct: isFinite(avgDAPct) && avgDAPct > 0 ? avgDAPct : 0.03,
    taxRate: isFinite(avgTaxRate) && avgTaxRate > 0 ? Math.min(avgTaxRate, 0.35) : 0.21,
    interestRate: isFinite(avgInterestRate) ? avgInterestRate : 0.05,
    openingDebt: latestDebt / 1e6,
    openingPPE: (latest.ppe ?? 0) / 1e6,
    openingCash: (latest.cash ?? 0) / 1e6,
    openingAR: (latest.accountsReceivable ?? 0) / 1e6,
    openingInventory: (latest.inventory ?? 0) / 1e6,
    openingAP: (latest.accountsPayable ?? 0) / 1e6,
    openingOtherAssets: Math.max(0, ((latest.totalAssets ?? 0) - (latest.cash ?? 0) - (latest.accountsReceivable ?? 0) - (latest.inventory ?? 0) - (latest.ppe ?? 0))) / 1e6,
    openingOtherLiabilities: Math.max(0, ((latest.totalLiabilities ?? 0) - (latest.shortTermDebt ?? 0) - (latest.longTermDebt ?? 0) - (latest.accountsPayable ?? 0))) / 1e6,
    openingEquity: (latest.equity ?? 0) / 1e6,
    debtRepaymentPct: 0.05,
    newDebtPct: 0,
    dividendPctNI: 0.15,
    buybackPctNI: 0.10,
  };
}
