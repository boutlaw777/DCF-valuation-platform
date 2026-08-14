import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { DashboardTable, type DashboardRow } from "@/components/model/DashboardTable";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { validateAssumptions, ratingIsTrustworthy } from "@/lib/assumptionValidation";
import { ratingFromIVPS, upsidePct, detectRatingDrift, isMaterialMove } from "@/lib/rating";
import type { DCFAssumptions, FinancialPeriod } from "@/types/model";

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");

  const models = await prisma.dCFModel.findMany({
    where: { userId: session.user.id },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });

  // Most recent version snapshot per model, used to detect rating drift since the last
  // refresh (improvement #5). One query for the whole page rather than per row.
  const versions = await prisma.modelVersion.findMany({
    where: { modelId: { in: models.map((m) => m.id) } },
    orderBy: { versionNum: "desc" },
    select: { modelId: true, versionNum: true, baseIVPS: true },
  });
  const latestVersion = new Map<string, { versionNum: number; baseIVPS: number | null }>();
  for (const v of versions) {
    if (!latestVersion.has(v.modelId)) {
      latestVersion.set(v.modelId, { versionNum: v.versionNum, baseIVPS: v.baseIVPS });
    }
  }

  const rows: DashboardRow[] = models.map((m) => {
    let currentPrice: number | undefined;
    let sector: string | undefined;
    let baseIVPS: number | undefined;
    // Coverage-universe ratings are withheld on the same basis as the model page: a
    // rating built on assumptions that contradict the filings is an artifact.
    let ratingTrusted = true;

    try {
      const data = JSON.parse(m.modelData as string) as {
        currentPrice?: number;
        sector?: string;
        assumptions?: DCFAssumptions;
        historicalPeriods?: FinancialPeriod[];
      };
      currentPrice = data.currentPrice;
      sector = data.sector;

      const a = data.assumptions;
      const hist = data.historicalPeriods;

      if (a && hist?.length) {
        ratingTrusted = ratingIsTrustworthy(validateAssumptions(a, hist));
      } else {
        ratingTrusted = false;
      }

      if (a && hist?.length) {
        let rev = hist[0].revenue / 1e6;
        const fcfs: number[] = [];
        const pvFcfs: number[] = [];
        for (let yr = 1; yr <= a.projectionYears; yr++) {
          rev *= (1 + a.revenueGrowthBase[yr - 1]);
          const nopat = rev * a.ebitMarginBase * (1 - a.taxRate);
          const fcf = nopat + rev * a.depreciationPct - rev * a.capexPct;
          fcfs.push(fcf);
          pvFcfs.push(fcf / Math.pow(1 + a.waccBase, yr - 0.5));
        }
        if (a.waccBase > a.terminalGrowthRate) {
          const tv = (fcfs[a.projectionYears - 1] * (1 + a.terminalGrowthRate)) / (a.waccBase - a.terminalGrowthRate);
          const pvTV = tv / Math.pow(1 + a.waccBase, a.projectionYears);
          const ev = pvFcfs.reduce((s, v) => s + v, 0) + pvTV;
          baseIVPS = (ev - a.netDebt - a.minorityInterest) / a.sharesOutstanding;
        }
      }
    } catch { ratingTrusted = false; }

    const upside = upsidePct(baseIVPS, currentPrice) ?? undefined;
    const rec = ratingTrusted ? (ratingFromIVPS(baseIVPS, currentPrice) ?? undefined) : undefined;

    // Drift is only meaningful where the rating itself is trustworthy.
    const prev = latestVersion.get(m.id);
    const drift = ratingTrusted
      ? detectRatingDrift(baseIVPS, prev?.baseIVPS, currentPrice)
      : null;

    return {
      id: m.id,
      ticker: m.ticker,
      companyName: m.companyName,
      sector,
      activeScenario: m.activeScenario,
      updatedAt: m.updatedAt.toISOString(),
      currentPrice,
      baseIVPS,
      rec,
      upside,
      needsReview: !ratingTrusted,
      drift: isMaterialMove(drift) && drift ? {
        previous: drift.previous,
        current: drift.current,
        changed: drift.changed,
        isReversal: drift.isReversal,
        ivpsChangePct: drift.ivpsChangePct,
        fromVersion: prev?.versionNum,
      } : undefined,
    };
  });

  const buyCount = rows.filter((r) => r.rec === "BUY").length;
  const sellCount = rows.filter((r) => r.rec === "SELL").length;
  const holdCount = rows.filter((r) => r.rec === "HOLD").length;

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Nav */}
      <nav className="bg-white border-b border-gray-200 px-6 py-3.5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-base font-bold text-[#0f2744] tracking-tight">BOE DCF</span>
          <span className="text-gray-300 text-sm">|</span>
          <span className="text-xs text-gray-400 font-medium uppercase tracking-widest">Speed to Conviction</span>
        </div>
        <div className="flex items-center gap-4">
          <span className="text-xs text-gray-500">{session.user.name ?? session.user.email}</span>
          <SignOutButton />
        </div>
      </nav>

      <main className="max-w-7xl mx-auto px-6 py-8">
        {/* Page header */}
        <div className="flex items-start justify-between mb-6">
          <div>
            <h1 className="text-xl font-bold text-gray-900 tracking-tight">Coverage Universe</h1>
            <p className="text-xs text-gray-400 mt-0.5 uppercase tracking-widest">BOE Analytics — Equity Research</p>
          </div>
          <Link href="/model/new">
            <Button size="sm">+ New Model</Button>
          </Link>
        </div>

        {/* Summary stats bar */}
        {rows.length > 0 && (
          <div className="bg-[#0f2744] rounded-xl px-6 py-4 mb-6 flex items-center gap-8 flex-wrap">
            <div>
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Models</p>
              <p className="text-2xl font-bold text-white font-mono">{rows.length}</p>
            </div>
            <div className="border-l border-blue-700 pl-8">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Buy</p>
              <p className="text-2xl font-bold text-green-400 font-mono">{buyCount}</p>
            </div>
            <div className="border-l border-blue-700 pl-8">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Hold</p>
              <p className="text-2xl font-bold text-amber-400 font-mono">{holdCount}</p>
            </div>
            <div className="border-l border-blue-700 pl-8">
              <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Sell</p>
              <p className="text-2xl font-bold text-red-400 font-mono">{sellCount}</p>
            </div>
            {rows.filter((r) => r.upside !== undefined).length > 0 && (
              <div className="border-l border-blue-700 pl-8">
                <p className="text-[10px] text-blue-300 uppercase tracking-widest font-semibold">Avg Upside</p>
                <p className={`text-2xl font-bold font-mono ${
                  (rows.reduce((s, r) => s + (r.upside ?? 0), 0) / rows.filter((r) => r.upside !== undefined).length) >= 0
                    ? "text-green-400" : "text-red-400"
                }`}>
                  {(() => {
                    const valid = rows.filter((r) => r.upside !== undefined);
                    const avg = valid.reduce((s, r) => s + (r.upside ?? 0), 0) / valid.length;
                    return `${avg >= 0 ? "+" : ""}${avg.toFixed(1)}%`;
                  })()}
                </p>
              </div>
            )}
            <div className="ml-auto text-right">
              <p className="text-[10px] text-blue-400 uppercase tracking-widest">BOE Analytics</p>
              <p className="text-[10px] text-blue-500">For Internal Use Only</p>
            </div>
          </div>
        )}

        {rows.length === 0 ? (
          <div className="bg-white rounded-xl border border-dashed border-gray-300 p-16 text-center">
            <p className="text-gray-400 text-base mb-2 font-medium">No models yet</p>
            <p className="text-gray-300 text-sm mb-6">Build your first DCF to start coverage.</p>
            <Link href="/model/new">
              <Button>Build your first DCF</Button>
            </Link>
          </div>
        ) : (
          <DashboardTable rows={rows} />
        )}
      </main>
    </div>
  );
}
