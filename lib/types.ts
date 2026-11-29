// Shared types across client + API.

// Signal mailbox message types.
export type SignalType =
  | "request" // connection request (tap a dot)
  | "accept" // recipient accepted; payload: its answer to the offer that came with the request (#24), if any
  | "decline" // recipient declined (or auto-declined while busy)
  | "offer" // WebRTC SDP offer
  | "answer" // WebRTC SDP answer
  | "ice" // WebRTC ICE candidate
  | "end"; // hang up / leave the connection

// Ids here are public handles: they name a user on the map and in signals, but
// prove nothing. Only the session token identifies the caller (#8).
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
  // false when the caller's row was reaped between the session lookup and the
  // heartbeat. A session that is already gone gets 401 instead. Either way the
  // client must re-join to be visible again.
  present: boolean;
  peers: PeerDot[];
  signals: SignalMsg[];
}

// Payload of a `decline` or `end` the server sends because the other user is gone (reaped or
// left), so the client can say why. Only the server sets it: a client's teardown payload is
// dropped (app/api/signal).
export const OFFLINE_REASON = "offline";
