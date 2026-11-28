// Shared types across client + API.

// Signal mailbox message types.
export type SignalType =
  | "request" // connection request (tap a dot)
  | "accept" // recipient accepted
  | "decline" // recipient declined (or auto-declined while busy)
  | "offer" // WebRTC SDP offer
  | "answer" // WebRTC SDP answer
  | "ice" // WebRTC ICE candidate
  | "end"; // hang up / leave the connection

export interface PeerDot {
  id: string;
  lat: number;
  lng: number;
  busy: boolean;
}

export interface SignalMsg {
  id: string;
  fromId: string;
  toId: string;
  type: SignalType;
  payload: string | null;
  createdAt: string;
}

export interface PollResponse {
  // false when the server has no presence row for the caller (reaped after a
  // pause, or removed by leave): the client must re-join to be visible again.
  present: boolean;
  peers: PeerDot[];
  signals: SignalMsg[];
}

// Payload of a server auto-decline sent because the requested user is gone
// (reaped or left), so the requester can be told why.
export const DECLINE_OFFLINE = "offline";
