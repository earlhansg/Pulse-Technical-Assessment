import { describe, expect, it } from "vitest";
import { EarlySignals, MAX_EARLY_SIGNALS, endOutcome } from "./handshake";
import { OFFLINE_REASON } from "./types";

// #24: while the prompt shows, the target holds the offer and ICE that came with the request, and
// answers them only once it accepts.
describe("EarlySignals", () => {
  it("holds the offer and ICE of the pending requester, and take() hands them over once", () => {
    const early = new EarlySignals();
    early.expect("alice");

    expect(early.hold("alice", "ice", "i1")).toBe(true);
    expect(early.hold("alice", "offer", "o1")).toBe(true);
    expect(early.hold("alice", "ice", "i2")).toBe(true);

    expect(early.take("alice")).toEqual({ offer: "o1", ice: ["i1", "i2"] });
    expect(early.take("alice")).toEqual({ offer: null, ice: [] });
  });

  it("drops anything from someone who isn't the pending requester", () => {
    const early = new EarlySignals();
    early.expect("alice");

    expect(early.hold("mallory", "offer", "o")).toBe(false);
    expect(early.hold("mallory", "ice", "i")).toBe(false);
    expect(early.take("alice")).toEqual({ offer: null, ice: [] });
    expect(early.take("mallory")).toEqual({ offer: null, ice: [] });
  });

  it("holds nothing before a request, or once it was declined, cancelled or accepted", () => {
    const early = new EarlySignals();
    expect(early.hold("alice", "offer", "o")).toBe(false);

    early.expect("alice");
    early.hold("alice", "offer", "o");
    early.expect(null); // declined, or the requester's end arrived
    expect(early.hold("alice", "ice", "late")).toBe(false);
    expect(early.take("alice")).toEqual({ offer: null, ice: [] });

    early.expect("alice");
    early.take("alice"); // accepted: the session takes it from here
    expect(early.hold("alice", "ice", "late")).toBe(false);
  });

  it("a new request starts empty", () => {
    const early = new EarlySignals();
    early.expect("alice");
    early.hold("alice", "offer", "old");
    early.expect("alice");

    expect(early.take("alice")).toEqual({ offer: null, ice: [] });
  });

  it("holds only offer and ice, with a payload", () => {
    const early = new EarlySignals();
    early.expect("alice");

    expect(early.hold("alice", "answer", "a")).toBe(false);
    expect(early.hold("alice", "accept", "a")).toBe(false);
    expect(early.hold("alice", "offer", null)).toBe(false);
    expect(early.take("alice")).toEqual({ offer: null, ice: [] });
  });

  it("holds at most MAX_EARLY_SIGNALS, and a newer offer replaces the older one", () => {
    const early = new EarlySignals();
    early.expect("alice");
    early.hold("alice", "offer", "o1");
    for (let i = 0; i < MAX_EARLY_SIGNALS + 5; i++) early.hold("alice", "ice", `i${i}`);
    early.hold("alice", "offer", "o2");

    const { offer, ice } = early.take("alice");
    expect(offer).toBe("o2");
    expect(ice).toHaveLength(MAX_EARLY_SIGNALS - 1);
  });

  it("once full of ICE, a first offer is dropped too", () => {
    const early = new EarlySignals();
    early.expect("alice");
    for (let i = 0; i < MAX_EARLY_SIGNALS; i++) early.hold("alice", "ice", `i${i}`);

    expect(early.hold("alice", "offer", "o")).toBe(false);
    expect(early.take("alice").offer).toBeNull();
  });
});

// #16: an `end` the server sends because the other user left (OFFLINE_REASON), against one a
// client sent (a cancel, a hang-up).
describe("endOutcome", () => {
  it("closes the prompt with a notice when the requester left, and quietly on a cancel", () => {
    expect(endOutcome("incoming", "alice", "alice", OFFLINE_REASON)).toEqual({
      action: "close",
      notice: "They went offline.",
    });
    expect(endOutcome("incoming", "alice", "alice", null)).toEqual({ action: "close", notice: null });
  });

  it("ends a request at once when its target accepted and left before we saw the accept", () => {
    expect(endOutcome("requesting", "bob", "bob", OFFLINE_REASON)).toEqual({
      action: "teardown",
      notice: "They went offline.",
    });
  });

  // A hang-up `end` from an earlier chat with the same person can land after we asked them again.
  it("keeps a request when a stale end from an earlier chat with them arrives", () => {
    expect(endOutcome("requesting", "bob", "bob", null)).toEqual({ action: "ignore" });
  });

  it("hangs up a chat on any end from the partner", () => {
    for (const payload of [null, OFFLINE_REASON]) {
      expect(endOutcome("connected", "bob", "bob", payload)).toEqual({
        action: "teardown",
        notice: "Stranger disconnected.",
      });
      expect(endOutcome("connecting", "bob", "bob", payload).action).toBe("teardown");
    }
  });

  it("ignores an end from anyone else, or when idle", () => {
    expect(endOutcome("incoming", "alice", "mallory", OFFLINE_REASON)).toEqual({ action: "ignore" });
    expect(endOutcome("connected", "bob", "mallory", null)).toEqual({ action: "ignore" });
    expect(endOutcome("idle", null, "bob", OFFLINE_REASON)).toEqual({ action: "ignore" });
  });
});
