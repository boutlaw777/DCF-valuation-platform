import { describe, expect, it } from "vitest";
import {
  MATERIAL_IVPS_MOVE_PCT,
  RATING_BAND,
  detectRatingDrift,
  isMaterialMove,
  ratingFromIVPS,
  upsidePct,
} from "@/lib/rating";

const PRICE = 100;

describe("ratingFromIVPS", () => {
  it("is a BUY above the band", () => {
    expect(ratingFromIVPS(PRICE * (1 + RATING_BAND) + 0.01, PRICE)).toBe("BUY");
  });

  it("is a SELL below the band", () => {
    expect(ratingFromIVPS(PRICE * (1 - RATING_BAND) - 0.01, PRICE)).toBe("SELL");
  });

  it("is a HOLD at either edge", () => {
    expect(ratingFromIVPS(PRICE * (1 + RATING_BAND), PRICE)).toBe("HOLD");
    expect(ratingFromIVPS(PRICE * (1 - RATING_BAND), PRICE)).toBe("HOLD");
  });

  it("returns null rather than defaulting to a view", () => {
    expect(ratingFromIVPS(null, PRICE)).toBeNull();
    expect(ratingFromIVPS(120, 0)).toBeNull();
    expect(ratingFromIVPS(NaN, PRICE)).toBeNull();
    expect(ratingFromIVPS(120, undefined)).toBeNull();
  });
});

describe("upsidePct", () => {
  it("expresses upside against the market price", () => {
    expect(upsidePct(130, PRICE)).toBeCloseTo(30, 6);
    expect(upsidePct(70, PRICE)).toBeCloseTo(-30, 6);
  });

  it("returns null when it cannot be computed", () => {
    expect(upsidePct(130, 0)).toBeNull();
    expect(upsidePct(undefined, PRICE)).toBeNull();
  });
});

describe("detectRatingDrift", () => {
  it("reports a band change", () => {
    const d = detectRatingDrift(130, 100, PRICE)!;
    expect(d.previous).toBe("HOLD");
    expect(d.current).toBe("BUY");
    expect(d.changed).toBe(true);
    expect(d.isReversal).toBe(false);
  });

  it("marks BUY to SELL as a reversal", () => {
    const d = detectRatingDrift(70, 130, PRICE)!;
    expect(d.isReversal).toBe(true);
    expect(d.changed).toBe(true);
  });

  it("reports no change when the rating holds", () => {
    const d = detectRatingDrift(105, 98, PRICE)!;
    expect(d.changed).toBe(false);
    expect(d.isReversal).toBe(false);
  });

  it("computes the move as a percentage of the previous value", () => {
    expect(detectRatingDrift(150, 100, PRICE)!.ivpsChangePct).toBeCloseTo(50, 6);
  });

  it("returns null when either side is missing", () => {
    expect(detectRatingDrift(130, null, PRICE)).toBeNull();
    expect(detectRatingDrift(null, 130, PRICE)).toBeNull();
    expect(detectRatingDrift(130, 100, null)).toBeNull();
  });

  it("scores both sides at the same price, so a pure price move never registers", () => {
    // Deliberate: these badges isolate *valuation* drift. A rating that moved because
    // the stock moved is surfaced by the refresh banner on the model page instead.
    const d = detectRatingDrift(120, 120, 90)!;
    expect(d.changed).toBe(false);
    expect(d.ivpsChangePct).toBeCloseTo(0, 6);
  });
});

describe("isMaterialMove", () => {
  it("is true for any rating change", () => {
    expect(isMaterialMove(detectRatingDrift(130, 100, PRICE))).toBe(true);
  });

  it("is true for a large move inside one band", () => {
    // Same rating either side, but the magnitude is what the band hides.
    const d = detectRatingDrift(150, 115, PRICE)!;
    expect(d.changed).toBe(false);
    expect(Math.abs(d.ivpsChangePct!)).toBeGreaterThan(MATERIAL_IVPS_MOVE_PCT);
    expect(isMaterialMove(d)).toBe(true);
  });

  it("is false for a small move inside one band", () => {
    expect(isMaterialMove(detectRatingDrift(105, 103, PRICE))).toBe(false);
  });

  it("is false for null", () => {
    expect(isMaterialMove(null)).toBe(false);
  });
});
