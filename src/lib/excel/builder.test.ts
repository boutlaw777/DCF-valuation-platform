import { describe, expect, it, beforeAll } from "vitest";
import ExcelJS from "exceljs";
import { buildDCFExcel } from "@/lib/excel/builder";
import { deriveBaselineAssumptions } from "@/lib/assumptionDefaults";
import { MATURE, model, withFacts } from "@/lib/__fixtures__/company";

const assumptions = withFacts(
  deriveBaselineAssumptions(MATURE, { marketCapUsd: 120e9 }).assumptions,
);
const subject = model(assumptions, MATURE);

let wb: ExcelJS.Workbook;
let assumptionsSheet: ExcelJS.Worksheet;

beforeAll(async () => {
  const buffer = await buildDCFExcel(subject);
  wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  assumptionsSheet = wb.getWorksheet("Assumptions")!;
});

/** Row number whose column A holds exactly `label`. */
function rowOf(label: string): number {
  let found = 0;
  assumptionsSheet.eachRow((row, n) => {
    const a = row.getCell("A").value;
    if (typeof a === "string" && a.trim() === label) found = n;
  });
  expect(found, `no row labelled "${label}"`).toBeGreaterThan(0);
  return found;
}

/** Every formula string in the workbook, across all sheets. */
function allFormulas(): string[] {
  const out: string[] = [];
  wb.eachSheet((ws) => {
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        const v = cell.value as { formula?: string } | null;
        if (v && typeof v === "object" && typeof v.formula === "string") out.push(v.formula);
      });
    });
  });
  return out;
}

describe("Excel export — assumption cell wiring", () => {
  /**
   * `writeSingle` returned `B${r - 1}` — one row above the cell it had just written —
   * so every cross-sheet reference to a single-value assumption pointed at the
   * assumption above it, or at a merged section header. `writeTriple`, right beside
   * it, always returned the correct row. The workbook's live formulas were wired to
   * the wrong inputs throughout.
   */
  const SINGLE_VALUE_INPUTS: Array<[string, number]> = [
    ["Tax Rate", assumptions.taxRate],
    ["D&A as % Revenue", assumptions.depreciationPct],
    ["Capex as % Revenue", assumptions.capexPct],
    ["A/R Days", assumptions.arDays!],
    ["Inventory Days", assumptions.inventoryDays!],
    ["A/P Days", assumptions.apDays!],
    ["Terminal Growth Rate", assumptions.terminalGrowthRate],
    ["Shares Outstanding (M)", assumptions.sharesOutstanding],
    ["Net Debt ($M)", assumptions.netDebt],
  ];

  for (const [label, expected] of SINGLE_VALUE_INPUTS) {
    it(`"${label}" holds its value in column B`, () => {
      expect(assumptionsSheet.getCell(`B${rowOf(label)}`).value).toBeCloseTo(expected, 6);
    });
  }

  it("every referenced assumption cell actually holds an input", () => {
    const referenced = new Set<string>();
    for (const f of allFormulas()) {
      for (const m of f.matchAll(/Assumptions!\$?([A-G])\$?(\d+)/g)) {
        referenced.add(`${m[1]}${m[2]}`);
      }
    }
    expect(referenced.size).toBeGreaterThan(5);

    const empty = [...referenced].filter((addr) => {
      const v = assumptionsSheet.getCell(addr).value;
      return v === null || v === undefined || v === "";
    });
    expect(empty, `formulas point at blank assumption cells: ${empty.join(", ")}`).toEqual([]);
  });

  it("formulas reference the tax rate at its own row, not the row above", () => {
    const taxRow = rowOf("Tax Rate");
    const formulas = allFormulas();
    expect(formulas.some((f) => f.includes(`Assumptions!B${taxRow}`))).toBe(true);
    expect(formulas.some((f) => f.includes(`Assumptions!B${taxRow - 1}`))).toBe(false);
  });
});

describe("Excel export — working capital", () => {
  /**
   * The Δ NWC row used to be (ΔRevenue × a "% of revenue change" driver) that nothing
   * in the app referenced, so the workbook's own FCFF was built on a different
   * working-capital model than the valuation it was exported from.
   */
  it("drives Δ NWC from the same day counts as the engine", () => {
    const cf = wb.getWorksheet("Cash Flow")!;
    const arCell = `Assumptions!B${rowOf("A/R Days")}`;
    const invCell = `Assumptions!B${rowOf("Inventory Days")}`;
    const apCell = `Assumptions!B${rowOf("A/P Days")}`;

    const nwcFormulas: string[] = [];
    cf.eachRow((row) => {
      const label = row.getCell("A").value;
      if (typeof label === "string" && label.includes("Change in Net Working Capital")) {
        row.eachCell((cell) => {
          const v = cell.value as { formula?: string } | null;
          if (v && typeof v === "object" && typeof v.formula === "string") nwcFormulas.push(v.formula);
        });
      }
    });

    expect(nwcFormulas.length).toBeGreaterThan(0);
    for (const f of nwcFormulas) {
      expect(f).toContain(arCell);
      expect(f).toContain(invCell);
      expect(f).toContain(apCell);
    }
  });

  it("measures year 1 against the opening balance sheet", () => {
    const openingRow = rowOf("Opening Net Working Capital ($M)");
    const expected =
      (MATURE[0].accountsReceivable + MATURE[0].inventory - MATURE[0].accountsPayable) / 1e6;
    // Opening balances are populated here, so the stored figures are used directly.
    expect(assumptionsSheet.getCell(`B${openingRow}`).value).toBeCloseTo(expected, 4);
    expect(allFormulas().some((f) => f.includes(`Assumptions!B${openingRow}`))).toBe(true);
  });

  it("no longer exposes the unused Δ NWC percentage driver", () => {
    let present = false;
    assumptionsSheet.eachRow((row) => {
      const a = row.getCell("A").value;
      if (typeof a === "string" && a.includes("NWC as % Revenue Change")) present = true;
    });
    expect(present).toBe(false);
  });
});

describe("Excel export — workbook shape", () => {
  it("contains the expected sheets", () => {
    const names = wb.worksheets.map((w) => w.name);
    for (const sheet of ["Assumptions", "Income Statement", "Cash Flow", "Balance Sheet", "DCF"]) {
      expect(names).toContain(sheet);
    }
  });
});
