import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoticeQueue, secondsLeft, type Notice } from "./notice-queue";

const MS = 5_000;

function setup(maxPending?: number) {
  const changes: (Notice | null)[] = [];
  const queue = createNoticeQueue((n) => changes.push(n), { durationMs: MS, maxPending });
  const text = () => queue.current()?.text ?? null;
  return { queue, changes, text };
}

describe("createNoticeQueue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps each of two notices raised 1 s apart for its full duration", () => {
    const { queue, text } = setup();
    queue.push("A");
    vi.advanceTimersByTime(1_000);
    queue.push("B");

    // A is not replaced by B, and runs its full time.
    vi.advanceTimersByTime(MS - 1_000 - 1);
    expect(text()).toBe("A");
    vi.advanceTimersByTime(1);
    // B starts only now, and A's timer can't cut it short.
    expect(text()).toBe("B");
    vi.advanceTimersByTime(MS - 1);
    expect(text()).toBe("B");
    vi.advanceTimersByTime(1);
    expect(text()).toBeNull();
  });

  it("keeps the type and announces each change once", () => {
    const { queue, changes } = setup();
    queue.push("Back", "success");
    vi.advanceTimersByTime(MS);
    expect(changes.map((n) => n && [n.text, n.type])).toEqual([["Back", "success"], null]);
  });

  it("drops a notice identical to the one shown or last queued", () => {
    const { queue, text } = setup();
    queue.push("Camera", "warning");
    queue.push("Camera", "warning");
    queue.push("Other");
    queue.push("Other");
    vi.advanceTimersByTime(MS);
    expect(text()).toBe("Other");
    vi.advanceTimersByTime(MS);
    expect(text()).toBeNull();
  });

  it("keeps at most maxPending waiting, dropping the oldest", () => {
    const { queue, text } = setup(2);
    for (const t of ["A", "B", "C", "D"]) queue.push(t);
    const seen: (string | null)[] = [text()];
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(MS);
      seen.push(text());
    }
    expect(seen).toEqual(["A", "C", "D", null]);
  });

  it("dispose clears the timer and the queue", () => {
    const { queue, changes } = setup();
    queue.push("A");
    queue.push("B");
    queue.dispose();
    vi.advanceTimersByTime(MS * 3);
    expect(changes.length).toBe(1);
    queue.push("C");
    expect(changes.length).toBe(1);
  });
});

describe("secondsLeft", () => {
  it("counts down whole seconds from the timeout and stops at zero", () => {
    expect(secondsLeft(1_000, 1_000, 30_000)).toBe(30);
    expect(secondsLeft(1_000, 1_001, 30_000)).toBe(30);
    expect(secondsLeft(1_000, 2_000, 30_000)).toBe(29);
    expect(secondsLeft(1_000, 31_000, 30_000)).toBe(0);
    expect(secondsLeft(1_000, 99_000, 30_000)).toBe(0);
  });
});
