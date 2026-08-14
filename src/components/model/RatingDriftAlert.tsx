"use client";

/**
 * Surfaces a rating or valuation move since the model's last saved version.
 *
 * Improvement #5 from the QA review: an analyst should not have to reopen every model
 * to notice that one has crossed from Hold to Sell.
 */

import Link from "next/link";
import { fmt } from "@/lib/utils";
import type { RatingDrift } from "@/lib/rating";
import { MATERIAL_IVPS_MOVE_PCT } from "@/lib/rating";

interface Props {
  drift: RatingDrift;
  /** Version number the comparison is against, for context. */
  fromVersion?: number;
  /** When set, renders a link through to the version history. */
  modelId?: string;
}

export function RatingDriftAlert({ drift, fromVersion, modelId }: Props) {
  const tone = drift.isReversal
    ? { wrap: "bg-red-50 border-red-300", text: "text-red-900", chip: "bg-red-700" }
    : drift.changed
      ? { wrap: "bg-amber-50 border-amber-300", text: "text-amber-900", chip: "bg-amber-600" }
      : { wrap: "bg-blue-50 border-blue-200", text: "text-blue-900", chip: "bg-blue-700" };

  const headline = drift.changed
    ? `Rating moved ${drift.previous} → ${drift.current}`
    : `Intrinsic value moved ${drift.ivpsChangePct! >= 0 ? "+" : ""}${fmt(drift.ivpsChangePct, 1)}% with no rating change`;

  return (
    <div className={`border rounded-xl px-5 py-3 mb-4 ${tone.wrap}`}>
      <div className="flex items-center gap-3 flex-wrap">
        <span className={`text-[10px] font-bold uppercase tracking-widest px-2 py-1 rounded text-white ${tone.chip}`}>
          {drift.isReversal ? "Reversal" : drift.changed ? "Rating Change" : "Valuation Move"}
        </span>
        <span className={`text-sm font-semibold ${tone.text}`}>{headline}</span>
      </div>
      <p className={`text-xs mt-1.5 leading-relaxed ${tone.text}`}>
        Base intrinsic value went from ${fmt(drift.previousIVPS, 2)} to ${fmt(drift.currentIVPS, 2)}
        {drift.ivpsChangePct !== null && ` (${drift.ivpsChangePct >= 0 ? "+" : ""}${fmt(drift.ivpsChangePct, 1)}%)`}
        {fromVersion !== undefined && ` since version ${fromVersion}`}.
        {drift.isReversal && " A BUY↔SELL reversal usually warrants re-reading the assumptions before acting."}
        {!drift.changed && ` Shown because the move exceeds ${MATERIAL_IVPS_MOVE_PCT}%, which the rating band alone would hide.`}
      </p>
      {modelId && (
        <Link
          href={`/model/${modelId}?tab=versions`}
          className={`text-xs font-semibold underline mt-1.5 inline-block ${tone.text}`}
        >
          Compare versions →
        </Link>
      )}
    </div>
  );
}
