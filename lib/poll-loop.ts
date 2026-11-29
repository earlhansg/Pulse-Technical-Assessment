export interface PollLoop {
  start(): void;
  stop(): void;
  // Polls now instead of waiting out the timer, e.g. when the user just accepted a request (#24).
  // During a poll, the next one starts as soon as it returns.
  kick(): void;
}

// The client's poll loop. Polls never overlap: the next one is scheduled only once the last one
// returned, with `delay` told how long that poll took (see nextPollDelay in lib/presence.ts).
export function createPollLoop(
  run: () => Promise<void>,
  delay: (elapsedMs: number) => number,
): PollLoop {
  let active = false;
  let running = false;
  let kicked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tick = async () => {
    timer = undefined;
    running = true;
    kicked = false;
    const started = Date.now();
    try {
      await run();
    } catch {}
    running = false;
    if (!active) return;
    timer = setTimeout(tick, kicked ? 0 : delay(Date.now() - started));
  };

  return {
    start() {
      if (active) return;
      active = true;
      void tick();
    },
    stop() {
      active = false;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
    kick() {
      if (!active) return;
      if (running) {
        kicked = true;
        return;
      }
      if (timer) clearTimeout(timer);
      void tick();
    },
  };
}
