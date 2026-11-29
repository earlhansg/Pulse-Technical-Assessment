import { describe, expect, it } from "vitest";
import {
  HANDSHAKE_POLL_INTERVAL_MS,
  POLL_INTERVAL_MS,
  REJOIN_MIN_INTERVAL_MS,
  nextPollDelay,
  shouldRejoin,
} from "./presence";

// #12: a connection needs three mailbox trips, so the client polls fast only while one is being set up.
describe("nextPollDelay", () => {
  it("waits POLL_INTERVAL_MS after the poll finished when idle or connected, however long it took", () => {
    expect(nextPollDelay(false, 0)).toBe(POLL_INTERVAL_MS);
    expect(nextPollDelay(false, 2_500)).toBe(POLL_INTERVAL_MS);
  });

  it("while handshaking, starts the next poll HANDSHAKE_POLL_INTERVAL_MS after this one started", () => {
    expect(HANDSHAKE_POLL_INTERVAL_MS).toBe(300);
    expect(nextPollDelay(true, 0)).toBe(300);
    expect(nextPollDelay(true, 120)).toBe(180);
    expect(nextPollDelay(true, 300)).toBe(0);
    expect(nextPollDelay(true, 2_500)).toBe(0); // never negative: polls still never overlap
  });
});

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
