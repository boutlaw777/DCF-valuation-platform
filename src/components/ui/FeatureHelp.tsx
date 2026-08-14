"use client";

/**
 * Collapsible "what is this for" explainer.
 *
 * Improvement #6 from the QA review: MD Interview and Generate Investment View were
 * found useful but their purpose wasn't clear during testing. Full write-ups live in
 * docs/FEATURES.md; this puts the short version where the feature actually is.
 */

import { useState, type ReactNode } from "react";

interface Props {
  title: string;
  children: ReactNode;
  /** Renders expanded on first paint — for features that need explaining up front. */
  defaultOpen?: boolean;
}

export function FeatureHelp({ title, children, defaultOpen = false }: Props) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="border border-gray-200 rounded-lg bg-gray-50 overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-4 py-2 text-left hover:bg-gray-100 transition-colors"
      >
        <span className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-gray-400 text-gray-500 text-[10px] font-bold"
          >
            ?
          </span>
          <span className="text-xs font-semibold text-gray-700">{title}</span>
        </span>
        <span className="text-[10px] text-gray-400 uppercase tracking-wider">
          {open ? "Hide" : "Show"}
        </span>
      </button>
      {open && (
        <div className="px-4 pb-3 pt-1 text-xs text-gray-600 leading-relaxed space-y-2 [&_strong]:text-gray-900">
          {children}
        </div>
      )}
    </div>
  );
}
