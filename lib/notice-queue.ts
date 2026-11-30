export type NoticeType = "info" | "success" | "warning";

export interface Notice {
  id: number;
  text: string;
  type: NoticeType;
}

export interface NoticeQueue {
  push(text: string, type?: NoticeType): void;
  current(): Notice | null;
  // Clears the timer and everything queued; later pushes are ignored (the page unmounted).
  dispose(): void;
}

// Long enough to read the longest notice twice.
export const NOTICE_MS = 5_000;
// A burst (a drop right after a decline, say) should not keep stale news on screen for long.
const MAX_PENDING = 3;

// The status messages the page shows, one at a time and each for its full duration. It owns one
// timer, for the notice on screen: the page used to start a timer per notice and never clear it,
// so a second notice replaced the first at once and the first one's timer then removed it early
// (#30).
export function createNoticeQueue(
  onChange: (notice: Notice | null) => void,
  opts: { durationMs?: number; maxPending?: number } = {},
): NoticeQueue {
  const durationMs = opts.durationMs ?? NOTICE_MS;
  const maxPending = opts.maxPending ?? MAX_PENDING;
  let shown: Notice | null = null;
  let pending: Notice[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let nextId = 1;

  const showNext = () => {
    shown = pending.shift() ?? null;
    timer = shown ? setTimeout(showNext, durationMs) : undefined;
    onChange(shown);
  };

  return {
    push(text, type = "info") {
      if (disposed) return;
      // The same news twice in a row (both camera paths, say) is shown once.
      const last = pending.at(-1) ?? shown;
      if (last && last.text === text && last.type === type) return;
      pending.push({ id: nextId++, text, type });
      if (pending.length > maxPending) pending = pending.slice(-maxPending);
      if (!shown) showNext();
    },
    current: () => shown,
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      shown = null;
      pending = [];
    },
  };
}

// Whole seconds left of a timeout that started at `startedAt`, for a countdown that matches the
// timer it describes (the request card and REQUEST_TIMEOUT_MS).
export function secondsLeft(startedAt: number, now: number, timeoutMs: number): number {
  return Math.max(0, Math.ceil((timeoutMs - (now - startedAt)) / 1000));
}
