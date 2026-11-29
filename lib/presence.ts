// How long a presence row survives without a heartbeat (poll). After this the
// dot is treated as offline and removed — implements "dot disappears when the
// user leaves" even if their tab closed without a clean leave.
export const STALE_MS = 15_000;

// Orphan signals (mailbox messages never drained) are cleaned up after this.
export const SIGNAL_TTL_MS = 60_000;

// How long a requester waits for an answer before its client gives up and cancels.
export const REQUEST_TIMEOUT_MS = 30_000;

// How long the server keeps honouring a request (#26). The cancel can be lost (a crash, a dropped
// network) while the requester stays online, so the request must also lapse on its own. A little
// longer than the client's timeout, so a request the client still waits on is never cut short.
export const REQUEST_TTL_MS = REQUEST_TIMEOUT_MS + 5_000;

// Client poll interval. Kept here so client + server reason about the same cadence.
export const POLL_INTERVAL_MS = 1_500;

// While a connection is being set up (a request is out, or the peers are
// negotiating), each step waits on the other side's next poll, and there are
// three of them, so the client polls this often instead (#12). Only then: an
// idle or connected client stays at POLL_INTERVAL_MS, so the database load of
// everyone else on the map doesn't change.
export const HANDSHAKE_POLL_INTERVAL_MS = 300;

// How long the client waits before its next poll. Idle: POLL_INTERVAL_MS after
// the last one finished, as before. Handshaking: counted from when the last one
// started, so a slow poll is followed at once. Polls still never overlap: the
// loop only schedules the next one after the last returned.
export function nextPollDelay(handshaking: boolean, elapsedMs: number): number {
  if (!handshaking) return POLL_INTERVAL_MS;
  return Math.max(0, HANDSHAKE_POLL_INTERVAL_MS - elapsedMs);
}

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
