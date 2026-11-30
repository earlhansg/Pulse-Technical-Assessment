// Pure pieces of the entry screen (#33), kept out of EntryGate.tsx so every state and message
// can be tested without a browser or a real permission prompt.

export type GateStatus = "idle" | "locating" | "error";
// Every way Enter can fail: the four location outcomes, and "unreachable" when the location was
// found but joining Pulse failed on the network (#42).
export type GateErrorKind = "denied" | "timeout" | "unavailable" | "unsupported" | "unreachable";

// High accuracy + maximumAge:0 forces a fresh fix (Wi-Fi/GPS scan) instead of reusing the
// browser's cached IP-based location.
export const GEO_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  timeout: 15_000,
  maximumAge: 0,
};

// GeolocationPositionError codes (named constants don't exist outside the browser).
const PERMISSION_DENIED = 1;
const TIMEOUT = 3;

export function locationErrorKind(code: number): GateErrorKind {
  if (code === PERMISSION_DENIED) return "denied";
  if (code === TIMEOUT) return "timeout";
  return "unavailable";
}

// One message per failure, each saying what happened and what to do next. Browsers don't ask a
// second time after a deny, so the denied copy says how to undo it before Try again can work.
export const GATE_ERRORS: Record<GateErrorKind, { title: string; body: string }> = {
  denied: {
    title: "Location is blocked for Pulse",
    body:
      "Open the site settings next to the address bar (the icon left of the URL), set Location " +
      "to Allow, then try again. On a phone, also check that location is on for your browser.",
  },
  timeout: {
    title: "Finding you took too long",
    body: `Your device didn't report a location in ${(GEO_OPTIONS.timeout ?? 0) / 1000} seconds. Move somewhere with a better signal or Wi-Fi and try again.`,
  },
  unavailable: {
    title: "Your location isn't available",
    body: "Your device couldn't work out where you are. Check that location services are on, then try again.",
  },
  unreachable: {
    title: "Couldn't reach Pulse",
    body: "Your location is fine, but Pulse didn't answer. Check your connection, then try again.",
  },
  unsupported: {
    title: "This browser can't share a location",
    body: "Pulse needs location access to place you on the map. Open it in a current version of Chrome, Edge, Firefox or Safari.",
  },
};
