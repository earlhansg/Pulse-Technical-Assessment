import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { applyPrivacyOffset, isValidLatLng } from "@/lib/geo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/join — body { id, lat, lng, restore? }.
// Normally lat/lng are the raw coords: a 1–3 km privacy offset is applied and
// only the offset dot is stored. Raw coordinates are never stored. The stored
// dot is returned so the client can restore it with `restore: true` after its
// row was reaped. Re-offsetting on every re-join would hand out a new random
// sample each time, and averaging samples converges on the real location.
// Restore adds no new power: a client can already place a dot anywhere.
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid body" }, { status: 400 });
  }

  const { id, lat, lng, restore } = (body ?? {}) as Record<string, unknown>;

  if (typeof id !== "string" || id.length < 8 || id.length > 64) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  if (!isValidLatLng(lat, lng)) {
    return Response.json({ error: "invalid coordinates" }, { status: 400 });
  }

  const offset =
    restore === true
      ? { lat: lat as number, lng: lng as number }
      : applyPrivacyOffset(lat as number, lng as number);

  await prisma.presence.upsert({
    where: { id },
    create: {
      id,
      lat: offset.lat,
      lng: offset.lng,
      busy: false,
      lastSeen: new Date(),
    },
    update: {
      lat: offset.lat,
      lng: offset.lng,
      lastSeen: new Date(),
    },
  });

  return Response.json({ ok: true, lat: offset.lat, lng: offset.lng });
}
