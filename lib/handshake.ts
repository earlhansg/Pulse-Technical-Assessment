import type { SignalType } from "./types";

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
