import { describe, expect, it } from "vitest";
import { EarlySignals, MAX_EARLY_SIGNALS } from "./handshake";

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
