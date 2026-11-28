import { describe, expect, it } from "vitest";
import { REJOIN_MIN_INTERVAL_MS, shouldRejoin } from "./presence";

describe("shouldRejoin", () => {
  const now = 1_000_000;

  it("does nothing while the server still has the caller", () => {
    expect(shouldRejoin(true, null, now)).toBe(false);
    expect(shouldRejoin(true, now - 10 * REJOIN_MIN_INTERVAL_MS, now)).toBe(false);
  });

  it("re-joins the first time the caller is missing", () => {
    expect(shouldRejoin(false, null, now)).toBe(true);
  });

  // Each join picks a fresh random offset, so unlimited re-joins (e.g. forced by a forged leave)
  // would let someone average the offsets back toward the real location.
  it("re-joins at most once per REJOIN_MIN_INTERVAL_MS", () => {
    expect(shouldRejoin(false, now - 1_000, now)).toBe(false);
    expect(shouldRejoin(false, now - REJOIN_MIN_INTERVAL_MS + 1, now)).toBe(false);
    expect(shouldRejoin(false, now - REJOIN_MIN_INTERVAL_MS, now)).toBe(true);
  });
});
