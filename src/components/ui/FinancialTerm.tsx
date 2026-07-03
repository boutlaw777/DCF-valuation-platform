"use client";
import { useRef, useState } from "react";

export const FINANCIAL_TERMS: Record<string, string> = {
  // General
  "Mkt Cap": "Market Capitalisation — Total market value of all outstanding shares",
  "IVPS": "Intrinsic Value Per Share — DCF-derived fair value per share",
  "Base IVPS": "Base Case Intrinsic Value Per Share — Fair value under base assumptions",
  "Bear IVPS": "Bear Case Intrinsic Value Per Share — Fair value under conservative assumptions",
  "Bull IVPS": "Bull Case Intrinsic Value Per Share — Fair value under optimistic assumptions",
  "EV": "Enterprise Value — Market Cap + Net Debt + Minority Interest",
  "WACC": "Weighted Average Cost of Capital — Blended required return on equity and debt",
  "TGR": "Terminal Growth Rate — Assumed perpetual growth rate beyond projection period",
  "TV": "Terminal Value — Value of all cash flows beyond the explicit projection period",
  "PV": "Present Value — Future cash flows discounted to today's value",
  "DCF": "Discounted Cash Flow — Valuation method based on projected future cash flows",
  "FCF": "Free Cash Flow — Operating cash flow minus capital expenditure",
  "UFCF": "Unlevered Free Cash Flow — FCF before interest payments, used in DCF",
  "NOPAT": "Net Operating Profit After Tax — EBIT × (1 – Tax Rate)",

  // Income Statement
  "EBITDA": "Earnings Before Interest, Tax, Depreciation & Amortisation",
  "EBIT": "Earnings Before Interest and Tax — Operating Income",
  "EPS": "Earnings Per Share — Net Income ÷ Shares Outstanding",
  "COGS": "Cost of Goods Sold — Direct costs of producing revenue",
  "GP": "Gross Profit — Revenue minus Cost of Goods Sold",
  "NI": "Net Income — Bottom-line profit after all expenses and taxes",
  "D&A": "Depreciation & Amortisation — Non-cash charge for asset wear",
  "YoY": "Year over Year — Growth rate compared to the same period last year",

  // Balance Sheet
  "AR": "Accounts Receivable — Money owed to the company by customers",
  "AP": "Accounts Payable — Money the company owes to suppliers",
  "NWC": "Net Working Capital — Current Assets minus Current Liabilities",
  "PP&E": "Property, Plant & Equipment — Tangible long-term assets",

  // Ratios & Metrics
  "ROIC": "Return on Invested Capital — NOPAT ÷ Invested Capital",
  "ROE": "Return on Equity — Net Income ÷ Shareholders' Equity",
  "ROA": "Return on Assets — Net Income ÷ Total Assets",
  "P/E": "Price to Earnings — Share Price ÷ Earnings Per Share",
  "EV/EBITDA": "Enterprise Value to EBITDA — Common valuation multiple",
  "EV/Rev": "Enterprise Value to Revenue — Valuation multiple for high-growth companies",
  "P/FCF": "Price to Free Cash Flow — Market Cap ÷ Annual Free Cash Flow",
  "P/B": "Price to Book — Share Price ÷ Book Value Per Share",
  "LTM": "Last Twelve Months — Trailing twelve month period",
  "NTM": "Next Twelve Months — Forward-looking twelve month period",
  "TTM": "Trailing Twelve Months — Same as LTM",

  // Scenarios
  "Bear": "Bear Case — Conservative scenario assuming weaker growth and margins",
  "Base": "Base Case — Central scenario reflecting most likely outcome",
  "Bull": "Bull Case — Optimistic scenario assuming stronger growth and margins",

  // Capital Structure
  "CapEx": "Capital Expenditure — Investment in fixed assets and infrastructure",
  "CapEx %": "Capital Expenditure as % of Revenue",
  "Net Debt": "Total Debt minus Cash — Net financial obligation",
  "AR Days": "Accounts Receivable Days — Average days to collect payment from customers",
  "AP Days": "Accounts Payable Days — Average days to pay suppliers",

  // Summary stats
  "Bear IVPS": "Bear Case Intrinsic Value Per Share — DCF fair value under conservative assumptions",
  "Base IVPS": "Base Case Intrinsic Value Per Share — DCF fair value under central assumptions",
  "Bull IVPS": "Bull Case Intrinsic Value Per Share — DCF fair value under optimistic assumptions",
  "Base WACC": "Base Case Weighted Average Cost of Capital — Blended required return used in Base DCF",
  "EBIT Margin": "EBIT Margin — Operating Income as a % of Revenue (EBIT ÷ Revenue)",
  "Rev. Growth (Avg)": "Average Revenue Growth — Mean annual revenue growth across the projection period",
  "Revenue CAGR": "Revenue Compound Annual Growth Rate — Smoothed annual revenue growth over projection period",
  "FCF CAGR": "Free Cash Flow Compound Annual Growth Rate — Smoothed FCF growth over projection period",
  "Terminal Growth": "Terminal Growth Rate — Assumed perpetual growth rate used in Gordon Growth Model",
  "TV % of EV": "Terminal Value as % of Enterprise Value — Higher % means valuation is more sensitive to long-term assumptions",
  "Intrinsic Value": "Intrinsic Value Per Share — DCF-derived fair value, what the model says the stock is worth",
  "Implied Upside": "Implied Upside/(Downside) — (IVPS – Current Price) ÷ Current Price",
  "Net Debt / EBITDA": "Net Debt to EBITDA — Leverage ratio; how many years of EBITDA to repay net debt",
  "Debt / EBITDA": "Gross Debt to EBITDA — Leverage ratio using total debt before cash offset",
  "Current Ratio": "Current Ratio — Current Assets ÷ Current Liabilities; measures short-term liquidity",
  "Quick Ratio": "Quick Ratio — (Current Assets – Inventory) ÷ Current Liabilities; stricter liquidity test",
  "FCF Margin": "Free Cash Flow Margin — FCF as a % of Revenue",
  "FCF Yield": "Free Cash Flow Yield — FCF Per Share ÷ Share Price",
  "EV Bridge": "Enterprise Value Bridge — Shows how EV converts to equity value (EV – Net Debt – Minority Interest)",
  "PV of FCFs": "Present Value of Free Cash Flows — Sum of all projected FCFs discounted to today",
  "PV of TV": "Present Value of Terminal Value — Terminal Value discounted back to today",
  "Discount Factor": "Discount Factor — 1 ÷ (1 + WACC)^Year — Applied to convert future cash flows to present value",

  // Other
  "QC": "Quality Control — Review process to validate model accuracy",
  "MD": "Managing Director — Senior banker or client who reviews the model",
  "IRR": "Internal Rate of Return — Discount rate that makes NPV equal to zero",
  "NPV": "Net Present Value — Sum of all discounted future cash flows",
  "CAGR": "Compound Annual Growth Rate — Smoothed annual growth over a period",
  "FY": "Fiscal Year — Company's annual accounting period",
  "LBO": "Leveraged Buyout — Acquisition financed primarily with debt",
  "M&A": "Mergers & Acquisitions",
};

interface Props {
  term: string;
  className?: string;
  children?: React.ReactNode;
}

const TOOLTIP_W = 256; // w-64 = 256px

export function FinancialTerm({ term, className = "", children }: Props) {
  const definition = FINANCIAL_TERMS[term];
  const ref = useRef<HTMLSpanElement>(null);
  const [offset, setOffset] = useState(0);

  if (!definition) {
    return <span className={className}>{children ?? term}</span>;
  }

  function handleMouseEnter() {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const vw = window.innerWidth;
    const half = TOOLTIP_W / 2;
    const padding = 12;

    // Default: centered (translateX = -50%)
    let shift = 0;
    if (centerX - half < padding) {
      // Too close to left edge — shift right
      shift = half - centerX + padding;
    } else if (centerX + half > vw - padding) {
      // Too close to right edge — shift left
      shift = vw - padding - centerX - half;
    }
    setOffset(shift);
  }

  return (
    <span className={`relative group inline-block ${className}`} ref={ref} onMouseEnter={handleMouseEnter}>
      <span className="border-b border-dotted border-current cursor-help">
        {children ?? term}
      </span>
      <span
        className="
          absolute bottom-full mb-2 z-50
          w-64 px-3 py-2 rounded-md shadow-lg
          bg-[#0f2744] text-white text-xs leading-snug
          opacity-0 group-hover:opacity-100
          pointer-events-none transition-opacity duration-150
          whitespace-normal text-center
        "
        style={{ left: "50%", transform: `translateX(calc(-50% + ${offset}px))` }}
      >
        <span className="font-bold">{term}</span>
        <br />
        {definition}
        <span
          className="absolute top-full border-4 border-transparent border-t-[#0f2744]"
          style={{ left: `calc(50% - ${offset}px)`, transform: "translateX(-50%)" }}
        />
      </span>
    </span>
  );
}
