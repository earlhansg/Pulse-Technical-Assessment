import { OFFLINE_REASON, type SignalType } from "./types";

// Caps what one requester can make us hold while the prompt shows. A real offer comes with a
// handful of ICE candidates; the server's mailbox cap (#9) already bounds a flood at 50 per sender.
export const MAX_EARLY_SIGNALS = 64;

// The offer and ICE a requester sends with its request (#24), held by the target while the prompt
// shows. Nothing is answered until the target accepts: its own answer and ICE (its addresses) only
// go out then. Only the pending requester's signals are held, and they are dropped once the request
// is declined, cancelled or accepted, so nothing from an ended request reaches a later session.
export class EarlySignals {
  private peerId: string | null = null;
  private offer: string | null = null;
  private ice: string[] = [];

  // Starts holding for this requester, or stops holding (null). Either way, drops what was held.
  expect(peerId: string | null) {
    this.peerId = peerId;
    this.offer = null;
    this.ice = [];
  }

  // Whether the signal was held. A newer offer replaces the older one.
  hold(fromId: string, type: SignalType, payload: string | null): boolean {
    if (fromId !== this.peerId || payload === null) return false;
    if (type === "offer") {
      if (this.offer === null && this.ice.length >= MAX_EARLY_SIGNALS) return false;
      this.offer = payload;
      return true;
    }
    if (type === "ice") {
      const held = this.ice.length + (this.offer === null ? 0 : 1);
      if (held >= MAX_EARLY_SIGNALS) return false;
      this.ice.push(payload);
      return true;
    }
    return false;
  }

  // Hands over what this requester sent and stops holding: the peer session takes it from here.
  take(peerId: string): { offer: string | null; ice: string[] } {
    const held =
      peerId === this.peerId ? { offer: this.offer, ice: this.ice } : { offer: null, ice: [] };
    this.expect(null);
    return held;
  }
}

export type ConnKind = "idle" | "requesting" | "incoming" | "connecting" | "connected";

// Also shown when the data channel closes on a hang-up (app/page.tsx), so both say the same.
export const PARTNER_LEFT = "They left the chat.";

export type EndOutcome =
  | { action: "ignore" }
  | { action: "close"; notice: string | null } // the prompt, back to the map
  | { action: "teardown"; notice: string };

// What an `end` from `fromId` does to a client in `kind` with `peerId` (#16). Only the server marks
// an `end` OFFLINE_REASON, when the sender left or was reaped.
export function endOutcome(
  kind: ConnKind,
  peerId: string | null,
  fromId: string,
  payload: string | null,
): EndOutcome {
  if (kind === "idle" || peerId !== fromId) return { action: "ignore" };
  const offline = payload === OFFLINE_REASON;
  // A cancel closes the prompt quietly.
  if (kind === "incoming") return { action: "close", notice: offline ? "They went offline." : null };
  if (kind === "requesting") {
    // They accepted and left before we saw the accept: their leave deleted it and sent this instead.
    // The server freed us both, so don't wait out the 30 s. Any other `end` from them while we ask
    // is a hang-up from an earlier chat that landed late, and must not cancel the new request.
    return offline ? { action: "teardown", notice: "They went offline." } : { action: "ignore" };
  }
  return { action: "teardown", notice: PARTNER_LEFT };
}
