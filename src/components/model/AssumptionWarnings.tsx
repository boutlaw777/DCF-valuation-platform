"use client";

/**
 * Surfaces assumptions that contradict the company's reported financials.
 *
 * Deliberately placed above the valuation output and not dismissible while a critical
 * warning is open: the failure mode this guards against is a confident-looking rating
 * built on inputs nobody checked.
 */

import { useState } from "react";
import type { AssumptionWarning } from "@/lib/assumptionValidation";

interface Props {
  warnings: AssumptionWarning[];
  /** Shown when assumptions could not be grounded in reported financials. */
  ungroundedFields?: string[];
}

const SEVERITY_STYLES = {
  critical: {
    wrap: "bg-red-50 border-red-300",
    title: "text-red-900",
    body: "text-red-900",
    chip: "bg-red-700 text-white",
    chipLabel: "Critical",
  },
  warning: {
    wrap: "bg-amber-50 border-amber-300",
    title: "text-amber-900",
    body: "text-amber-900",
    chip: "bg-amber-600 text-white",
    chipLabel: "Review",
  },
  info: {
    wrap: "bg-blue-50 border-blue-200",
    title: "text-blue-900",
    body: "text-blue-900",
    chip: "bg-blue-700 text-white",
    chipLabel: "Note",
  },
} as const;

function pct(n: number | undefined): string {
  return n == null ? "—" : `${(n * 100).toFixed(1)}%`;
}

export function AssumptionWarnings({ warnings, ungroundedFields }: Props) {
  const [expanded, setExpanded] = useState(true);

  if (warnings.length === 0) return null;

  const critical = warnings.filter((w) => w.severity === "critical");
  const tone = SEVERITY_STYLES[critical.length > 0 ? "critical" : "warning"];

  return (
    <div className={`border rounded-xl mb-4 overflow-hidden ${tone.wrap}`}>
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-3 px-5 py-3 text-left"
        aria-expanded={expanded}
      >
        <div className="flex items-center gap-3">
          <span className={`text-[10px] font-bold uppercase tracking-widest px-2 py-1 rounded ${tone.chip}`}>
            {tone.chipLabel}
          </span>
          <span className={`text-sm font-semibold ${tone.title}`}>
            {critical.length > 0
              ? `${critical.length} assumption${critical.length === 1 ? "" : "s"} contradict${critical.length === 1 ? "s" : ""} reported financials`
              : `${warnings.length} assumption${warnings.length === 1 ? "" : "s"} to review`}
          </span>
        </div>
        <span className={`text-xs ${tone.body} opacity-70`}>{expanded ? "Hide" : "Show"}</span>
      </button>

      {expanded && (
        <div className="px-5 pb-4 space-y-3">
          {warnings.map((w, i) => {
            const s = SEVERITY_STYLES[w.severity];
            return (
              <div key={`${w.field}-${i}`} className="border-t pt-3 first:border-t-0 first:pt-0 border-black/10">
                <div className="flex items-start gap-2 flex-wrap">
                  <span className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${s.chip}`}>
                    {s.chipLabel}
                  </span>
                  <span className={`text-xs font-semibold ${s.title}`}>{w.label}</span>
                  {w.modelValue != null && w.actualValue != null && (
                    <span className="text-[11px] font-mono text-black/60">
                      model {pct(w.modelValue)} · actual {pct(w.actualValue)}
                    </span>
                  )}
                </div>
                <p className={`text-xs leading-relaxed mt-1.5 ${s.body}`}>{w.message}</p>
              </div>
            );
          })}

          {ungroundedFields && ungroundedFields.length > 0 && (
            <div className="border-t border-black/10 pt-3">
              <p className={`text-[11px] ${tone.body} opacity-80`}>
                <span className="font-semibold">Not grounded in filings:</span>{" "}
                {ungroundedFields.join("; ")}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
