// How long a presence row survives without a heartbeat (poll). After this the
// dot is treated as offline and removed — implements "dot disappears when the
// user leaves" even if their tab closed without a clean leave.
export const STALE_MS = 15_000;

// Orphan signals (mailbox messages never drained) are cleaned up after this.
export const SIGNAL_TTL_MS = 60_000;

// Client poll interval. Kept here so client + server reason about the same cadence.
export const POLL_INTERVAL_MS = 1_500;

// A client whose row was reaped (a long pause: background tab, sleep, network
// drop) re-joins by restoring the same offset dot (see app/api/join). The cap
// keeps a client that keeps being removed (e.g. by a forged leave) from
// hammering /api/join.
export const REJOIN_MIN_INTERVAL_MS = 30_000;

export function shouldRejoin(
  present: boolean,
  lastRejoinAt: number | null,
  now: number,
): boolean {
  if (present) return false;
  return lastRejoinAt === null || now - lastRejoinAt >= REJOIN_MIN_INTERVAL_MS;
}
