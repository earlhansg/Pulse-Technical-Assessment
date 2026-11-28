import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { DECLINE_OFFLINE, type SignalType } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_TYPES: SignalType[] = [
  "request",
  "accept",
  "decline",
  "offer",
  "answer",
  "ice",
  "end",
];

const MAX_PAYLOAD = 64 * 1024; // SDP/ICE are small; cap to be safe.

// POST /api/signal — body { fromId, toId, type, payload? }
// Drops one message into the recipient's mailbox. Also manages the `busy`
// flag so a user can only be in one connection at a time.
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid body" }, { status: 400 });
  }

  const { fromId, toId, type, payload } = (body ?? {}) as Record<
    string,
    unknown
  >;

  if (typeof fromId !== "string" || typeof toId !== "string") {
    return Response.json({ error: "invalid ids" }, { status: 400 });
  }
  if (typeof type !== "string" || !VALID_TYPES.includes(type as SignalType)) {
    return Response.json({ error: "invalid type" }, { status: 400 });
  }
  if (
    payload !== undefined &&
    payload !== null &&
    (typeof payload !== "string" || payload.length > MAX_PAYLOAD)
  ) {
    return Response.json({ error: "invalid payload" }, { status: 400 });
  }

  const signalType = type as SignalType;
  const payloadStr = typeof payload === "string" ? payload : null;

  // Enforce "one active connection at a time": if the target is already busy,
  // auto-decline the request instead of delivering it.
  if (signalType === "request") {
    const target = await prisma.presence.findUnique({
      where: { id: toId },
      select: { busy: true },
    });
    if (!target) {
      // Target went offline — tell the initiator it was declined, and why.
      await sendDecline(toId, fromId, DECLINE_OFFLINE);
      return Response.json({ ok: true, autoDeclined: true });
    }
    if (target.busy) {
      await sendDecline(toId, fromId);
      return Response.json({ ok: true, autoDeclined: true });
    }
  }

  // Busy transitions. Each busy row records its partner, so the pair can be
  // freed later even if one side leaves or is reaped (see /api/leave, /api/poll).
  // - accept: the connection is now active → mark BOTH peers busy, as partners.
  // - end: free the pair, but only rows actually partnered with each other, so
  //   a stray end (e.g. a cancelled request to someone now in another chat)
  //   can't free a third party's call.
  // - decline: free both peers (narrowed in #6).
  if (signalType === "accept") {
    // Independent writes: no transactions over the PgBouncer pooler. A row
    // already in another chat is left alone: a late accept (the requester gave
    // up and connected elsewhere) must not overwrite that chat's partner. The
    // requester's client answers it with `end`, which frees the accepter.
    for (const [id, partnerId] of [
      [fromId, toId],
      [toId, fromId],
    ]) {
      await prisma.presence.updateMany({
        where: { id, OR: [{ busy: false }, { partnerId }] },
        data: { busy: true, partnerId },
      });
    }
  } else if (signalType === "end") {
    await prisma.presence.updateMany({
      where: {
        OR: [
          { id: fromId, partnerId: toId },
          { id: toId, partnerId: fromId },
        ],
      },
      data: { busy: false, partnerId: null },
    });
  } else if (signalType === "decline") {
    await prisma.presence.updateMany({
      where: { id: { in: [fromId, toId] } },
      data: { busy: false, partnerId: null },
    });
  }

  await prisma.signal.create({
    data: { fromId, toId, type: signalType, payload: payloadStr },
  });

  return Response.json({ ok: true });
}

// Helper: deliver an auto-decline from `target` back to `initiator`.
async function sendDecline(
  targetId: string,
  initiatorId: string,
  reason: string | null = null,
) {
  await prisma.signal.create({
    data: { fromId: targetId, toId: initiatorId, type: "decline", payload: reason },
  });
}
