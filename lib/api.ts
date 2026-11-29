// Client-side helpers for talking to the coordination API.
// `token` is the session secret /api/join issued to this tab (#8). It proves who we are, so it
// stays in memory and goes in a header (or the leave beacon's body), never in a URL.
import type { PollResponse, SignalType } from "@/lib/types";

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// Returns the session token and the (offset) dot the server stored, or null if
// the join was refused. Pass the current token, if any, to keep the session.
// With `restore`, lat/lng must be a dot an earlier join returned: the server
// stores it as is instead of picking a new random offset.
export async function join(
  token: string | null,
  lat: number,
  lng: number,
  restore = false,
): Promise<{ token: string; lat: number; lng: number } | null> {
  const res = await fetch("/api/join", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? auth(token) : {}) },
    body: JSON.stringify({ lat, lng, restore }),
  });
  if (!res.ok) return null;
  const { token: issued, lat: dotLat, lng: dotLng } = await res.json();
  return { token: issued, lat: dotLat, lng: dotLng };
}

// null when the server no longer knows this session (reaped or left): re-join.
export async function poll(token: string): Promise<PollResponse | null> {
  const res = await fetch("/api/poll", { cache: "no-store", headers: auth(token) });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`poll failed: ${res.status}`);
  return res.json();
}

// Resolves false when the server refused the signal (e.g. no pending or active
// connection with `toId` any more).
export async function sendSignal(
  token: string,
  toId: string,
  type: SignalType,
  payload?: string,
): Promise<boolean> {
  const res = await fetch("/api/signal", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth(token) },
    body: JSON.stringify({ toId, type, payload }),
  });
  return res.ok;
}

// Fire-and-forget leave that survives the tab closing.
export function leave(token: string): void {
  const body = JSON.stringify({ token });
  if (typeof navigator !== "undefined" && navigator.sendBeacon) {
    navigator.sendBeacon("/api/leave", body);
  } else {
    void fetch("/api/leave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    });
  }
}
