import type { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { applyPrivacyOffset, isValidLatLng } from "@/lib/geo";
import { clientKey, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { bearerToken, findCaller, hashToken, newToken } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/join — body { lat, lng, restore? }, optional `Authorization: Bearer <token>`.
// The server issues the session (#8): a join without a live token gets a new secret token and a
// new public handle, so no one can join "as" someone else and move their dot. A join with the
// caller's own token updates their row and keeps the token. The token is returned once and only
// its hash is stored.
//
// Normally lat/lng are the raw coords: a 1–3 km privacy offset is applied and
// only the offset dot is stored. Raw coordinates are never stored. The stored
// dot is returned so the client can restore it with `restore: true` after its
// row was reaped (the token went with the row, so that starts a new session at
// the old dot). Re-offsetting on every re-join would hand out a new random
// sample each time, and averaging samples converges on the real location.
// Restore adds no new power: a client can already place a dot anywhere.
export async function POST(request: NextRequest) {
  // Limited per client IP (#9), since a caller without a session has nothing else to be counted
  // by: otherwise one client can fill the map with fake dots.
  const limit = await rateLimit("join", clientKey(request));
  if (!limit.ok) return tooManyRequests(limit.retryAfterS);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid body" }, { status: 400 });
  }

  const { lat, lng, restore } = (body ?? {}) as Record<string, unknown>;

  if (!isValidLatLng(lat, lng)) {
    return Response.json({ error: "invalid coordinates" }, { status: 400 });
  }

  const offset =
    restore === true
      ? { lat: lat as number, lng: lng as number }
      : applyPrivacyOffset(lat as number, lng as number);

  const token = bearerToken(request);
  const caller = await findCaller(token);
  if (token && caller) {
    await prisma.presence.updateMany({
      where: { id: caller.id },
      data: { lat: offset.lat, lng: offset.lng, lastSeen: new Date() },
    });
    return Response.json({ ok: true, token, lat: offset.lat, lng: offset.lng });
  }

  const fresh = newToken();
  await prisma.presence.create({
    data: {
      id: randomUUID(),
      tokenHash: hashToken(fresh),
      lat: offset.lat,
      lng: offset.lng,
      busy: false,
      lastSeen: new Date(),
    },
  });

  return Response.json({ ok: true, token: fresh, lat: offset.lat, lng: offset.lng });
}
