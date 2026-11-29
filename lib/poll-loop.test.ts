import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPollLoop } from "./poll-loop";

const DELAY = 1_500;

// A poll the test finishes by hand, to see what happens while one is in flight.
function deferredRun() {
  let inFlight = 0;
  let maxInFlight = 0;
  const finishers: (() => void)[] = [];
  const run = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        finishers.push(() => {
          inFlight--;
          resolve();
        });
      }),
  );
  return { run, finish: () => finishers.shift()?.(), maxInFlight: () => maxInFlight };
}

describe("createPollLoop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("polls at once, then again after the delay", async () => {
    const run = vi.fn(async () => {});
    const loop = createPollLoop(run, () => DELAY);
    loop.start();
    expect(run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(DELAY - 1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  // #24: the accepter is on the 1.5 s idle timer while the prompt shows; Accept must not wait it out.
  it("a kick while waiting polls at once, and the timer starts over from that poll", async () => {
    const run = vi.fn(async () => {});
    const loop = createPollLoop(run, () => DELAY);
    loop.start();
    await vi.advanceTimersByTimeAsync(100);

    loop.kick();
    expect(run).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(DELAY - 1);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);
    loop.stop();
  });

  it("a kick during a poll polls right after it, and polls never overlap", async () => {
    const { run, finish, maxInFlight } = deferredRun();
    const loop = createPollLoop(run, () => DELAY);
    loop.start();

    loop.kick();
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    expect(maxInFlight()).toBe(1);
    loop.stop();
  });

  it("the delay is chosen when a poll ends, from how long it took", async () => {
    const { run, finish } = deferredRun();
    const delay = vi.fn(() => DELAY);
    const loop = createPollLoop(run, delay);
    loop.start();
    await vi.advanceTimersByTimeAsync(400);
    finish();
    await vi.advanceTimersByTimeAsync(0);

    expect(delay).toHaveBeenCalledWith(400);
    loop.stop();
  });

  it("a failed poll keeps the loop going", async () => {
    const run = vi.fn(async () => {
      throw new Error("network");
    });
    const loop = createPollLoop(run, () => DELAY);
    loop.start();
    await vi.advanceTimersByTimeAsync(DELAY);

    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("after stop, nothing polls, not even a kick or a poll that was in flight", async () => {
    const { run, finish } = deferredRun();
    const loop = createPollLoop(run, () => DELAY);
    loop.start();
    loop.stop();
    finish();
    loop.kick();
    await vi.advanceTimersByTimeAsync(DELAY * 3);

    expect(run).toHaveBeenCalledTimes(1);
  });
});
