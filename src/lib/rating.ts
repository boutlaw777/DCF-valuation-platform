/**
 * Rating derivation and drift detection.
 *
 * The BUY/HOLD/SELL thresholds were previously inlined in the dashboard, the executive
 * summary and the memo components. Three copies of the same numbers is three chances
 * for them to disagree, so they live here now.
 */

export type Rating = "BUY" | "SELL" | "HOLD";

/** Upside above this is a BUY; below the negative of it, a SELL. */
export const RATING_BAND = 0.10;

/**
 * Rating implied by intrinsic value against the market price.
 * Returns null when either input is missing, rather than defaulting to a view.
 */
export function ratingFromIVPS(
  ivps: number | null | undefined,
  price: number | null | undefined,
): Rating | null {
  if (!ivps || !price || price <= 0 || !Number.isFinite(ivps)) return null;
  if (ivps > price * (1 + RATING_BAND)) return "BUY";
  if (ivps < price * (1 - RATING_BAND)) return "SELL";
  return "HOLD";
}

/** Upside/(downside) as a percentage. Null when it cannot be computed. */
export function upsidePct(
  ivps: number | null | undefined,
  price: number | null | undefined,
): number | null {
  if (!ivps || !price || price <= 0 || !Number.isFinite(ivps)) return null;
  return ((ivps - price) / price) * 100;
}

/** Ordering used to decide how far a rating moved. */
const RATING_RANK: Record<Rating, number> = { SELL: 0, HOLD: 1, BUY: 2 };

export interface RatingDrift {
  previous: Rating;
  current: Rating;
  /** True for any band change; BUY↔SELL is a two-step move. */
  changed: boolean;
  /** BUY→SELL or SELL→BUY — a full reversal of the view. */
  isReversal: boolean;
  previousIVPS: number;
  currentIVPS: number;
  /** Change in intrinsic value, as a percentage of the previous value. */
  ivpsChangePct: number | null;
}

/**
 * Whether a model's rating has moved since its last saved version.
 *
 * Compares against the most recent version snapshot, so it answers "did this model's
 * conclusion change when it was last refreshed" — the case where an analyst needs to
 * revisit a name they thought was settled.
 */
export function detectRatingDrift(
  currentIVPS: number | null | undefined,
  previousIVPS: number | null | undefined,
  price: number | null | undefined,
): RatingDrift | null {
  const current = ratingFromIVPS(currentIVPS, price);
  const previous = ratingFromIVPS(previousIVPS, price);
  if (!current || !previous || !currentIVPS || !previousIVPS) return null;

  return {
    previous,
    current,
    changed: previous !== current,
    isReversal: Math.abs(RATING_RANK[current] - RATING_RANK[previous]) === 2,
    previousIVPS,
    currentIVPS,
    ivpsChangePct: previousIVPS !== 0
      ? ((currentIVPS - previousIVPS) / Math.abs(previousIVPS)) * 100
      : null,
  };
}

/**
 * Material valuation move with no rating change — e.g. intrinsic value drops 30% but
 * stays a BUY. Worth surfacing: the rating band hides the magnitude.
 */
export const MATERIAL_IVPS_MOVE_PCT = 20;

export function isMaterialMove(drift: RatingDrift | null): boolean {
  if (!drift) return false;
  return drift.changed
    || (drift.ivpsChangePct !== null && Math.abs(drift.ivpsChangePct) >= MATERIAL_IVPS_MOVE_PCT);
}
