/**
 * Reads the real stored models and runs the validation gate against them, to confirm
 * whether the rating would be withheld for each one.
 */
import { PrismaClient } from "@prisma/client";
import { validateAssumptions, ratingIsTrustworthy } from "@/lib/assumptionValidation";
import { trailingEbitMargin } from "@/lib/assumptionDefaults";
import { ivpsOf } from "@/lib/valuation";
import { ratingFromIVPS, upsidePct } from "@/lib/rating";
import type { DCFAssumptions, FinancialPeriod } from "@/types/model";

const prisma = new PrismaClient();

async function main() {
  const models = await prisma.dCFModel.findMany({ orderBy: { updatedAt: "desc" } });
  console.log(`${models.length} model(s) in prisma/dev.db\n`);

  for (const m of models) {
    console.log(`── ${m.ticker} (${m.companyName}) · scenario=${m.activeScenario} · ${m.id}`);
    let data: {
      assumptions?: DCFAssumptions;
      historicalPeriods?: FinancialPeriod[];
      assumptionProvenance?: string;
      currentPrice?: number;
    };
    try {
      data = JSON.parse(m.modelData as string);
    } catch (e) {
      console.log(`   modelData is not valid JSON: ${e instanceof Error ? e.message : e}\n`);
      continue;
    }

    const a = data.assumptions;
    const hist = data.historicalPeriods;
    console.log(`   assumptions present      : ${!!a}`);
    console.log(`   historicalPeriods present: ${!!hist} (${hist?.length ?? 0} periods)`);
    console.log(`   stored provenance        : ${data.assumptionProvenance ?? "(none — pre-fix model)"}`);

    if (!a || !hist?.length) {
      console.log(`   → ratingTrusted = false → dashboard shows REVIEW\n`);
      continue;
    }

    const actual = trailingEbitMargin(hist);
    console.log(`   stored ebitMarginBase    : ${(a.ebitMarginBase * 100).toFixed(1)}%`);
    console.log(`   trailing actual margin   : ${actual === null ? "n/a" : `${(actual * 100).toFixed(1)}%`}`);
    console.log(`   stored openingDebt       : ${a.openingDebt}`);
    console.log(`   stored currentDebtPct    : ${a.currentDebtPct ?? "(none)"}`);

    // The valuation every surface now shows, straight from the shared engine. A null
    // here means the model cannot support a DCF at all — check the warnings below.
    const bear = ivpsOf(a, hist, "bear");
    const base = ivpsOf(a, hist, "base");
    const bull = ivpsOf(a, hist, "bull");
    const price = data.currentPrice ?? 0;
    const money = (v: number | null) => (v === null ? "n/a" : `$${v.toFixed(2)}`);
    console.log(`   IVPS bear/base/bull      : ${money(bear)} / ${money(base)} / ${money(bull)}`);
    const up = upsidePct(base, price);
    console.log(
      `   market price             : ${price > 0 ? `$${price.toFixed(2)}` : "(none stored)"}` +
      `${up === null ? "" : `  → ${ratingFromIVPS(base, price)} (${up >= 0 ? "+" : ""}${up.toFixed(1)}%)`}`,
    );

    const warnings = validateAssumptions(a, hist);
    const trusted = ratingIsTrustworthy(warnings);
    console.log(`   warnings                 : ${warnings.length} (${warnings.filter((w) => w.severity === "critical").length} critical)`);
    for (const w of warnings) console.log(`      [${w.severity}] ${w.label}`);
    console.log(`   → ratingTrusted = ${trusted} → dashboard shows ${trusted ? "a BUY/HOLD/SELL rating" : "REVIEW"}\n`);
  }

  await prisma.$disconnect();
}

main();
