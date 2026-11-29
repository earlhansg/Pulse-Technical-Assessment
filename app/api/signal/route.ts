import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { POLL_INTERVAL_MS, REQUEST_TTL_MS } from "@/lib/presence";
import { MAILBOX_LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { bearerToken, findCaller } from "@/lib/session";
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
const MAX_ID = 64; // handles are server-made UUIDs (36 chars)

// POST /api/signal — body { toId, type, payload? }, `Authorization: Bearer <token>`.
// Drops one message into the recipient's mailbox. Also manages the `busy`
// flag so a user can only be in one connection at a time. The sender is
// whoever the token belongs to: a `fromId` in the body is ignored (#8).
export async function POST(request: NextRequest) {
  const caller = await findCaller(bearerToken(request));
  if (!caller) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const fromId = caller.id;
  // The body is checked before any database call, so the rate limit, the target lookup and the
  // mailbox count can run together (#12): every mailbox trip of a handshake starts with this post.
  const parsed = await parseBody(request, fromId);
  // Teardown always gets through the mailbox cap below, or a partner who never drains could stop
  // the other side from hanging up and leave them busy. It carries nothing from the client (the
  // "offline" reason on a decline is only ever set by the server), so skipping the cap can't
  // reopen the flood: each one is a small row, and the rate limit still applies.
  const teardown = parsed.ok && (parsed.type === "end" || parsed.type === "decline");
  const [limit, target, mailbox] = await Promise.all([
    rateLimit("signal", fromId),
    parsed.ok
      ? prisma.presence.findUnique({
          where: { id: parsed.toId },
          select: { id: true, busy: true, partnerId: true, pendingTo: true, pendingSince: true },
        })
      : null,
    parsed.ok && !teardown
      ? Promise.all([
          prisma.signal.count({ where: { toId: parsed.toId, fromId } }),
          prisma.signal.count({ where: { toId: parsed.toId } }),
        ])
      : null,
  ]);
  // Before any write (#9), so a refused signal stores nothing and moves no flag. An invalid body
  // still counts, and the limit still answers first, as when it ran before the body was read.
  if (!limit.ok) return tooManyRequests(limit.retryAfterS);
  if (!parsed.ok) return parsed.error;
  const { toId, type: signalType } = parsed;
  const payloadStr = teardown ? null : parsed.payload;

  // Cap what waits in the recipient's mailbox (#9), before any write: the rate limit alone still
  // lets a partner queue 120 × 64 KB a minute for someone who isn't draining it. Per sender, so
  // one sender can't shut others out, and in total. Count-then-insert can overshoot by a few under
  // concurrent calls, which is fine for an abuse cap.
  if (mailbox) {
    const [fromSender, total] = mailbox;
    if (fromSender >= MAILBOX_LIMITS.perSender || total >= MAILBOX_LIMITS.total) {
      return tooManyRequests(Math.ceil(POLL_INTERVAL_MS / 1000), "mailbox full");
    }
  }

  // Enforce "one active connection at a time": if the target is already busy,
  // auto-decline the request instead of delivering it. A delivered request is
  // recorded as pending, which is what lets the target answer it.
  if (signalType === "request") {
    if (!target) {
      // Target went offline — tell the initiator it was declined, and why.
      await sendDecline(toId, fromId, DECLINE_OFFLINE);
      return Response.json({ ok: true, autoDeclined: true });
    }
    if (target.busy) {
      await sendDecline(toId, fromId);
      return Response.json({ ok: true, autoDeclined: true });
    }
    await prisma.presence.updateMany({
      where: { id: fromId },
      data: { pendingTo: toId, pendingSince: new Date() },
    });
  } else if (!target || !connected(signalType, caller, target, Date.now())) {
    return Response.json({ error: "no connection" }, { status: 403 });
  }

  // None of the flag writes below reads another's result (pendingTo and busy/partnerId are
  // separate columns, and each write sets fixed values), so they run together (#12).
  const writes: Promise<unknown>[] = [];

  // The request this answers or cancels is settled, so it can't be answered again.
  if (signalType === "accept" || signalType === "decline") {
    writes.push(
      prisma.presence.updateMany({
        where: { id: toId, pendingTo: fromId },
        data: { pendingTo: null, pendingSince: null },
      }),
    );
  }
  if (signalType === "accept") {
    // An accepter is in a chat now, so a request they sent earlier is void even
    // if its cancel was lost: that target must not be able to accept it later.
    writes.push(
      prisma.presence.updateMany({
        where: { id: fromId },
        data: { pendingTo: null, pendingSince: null },
      }),
    );
  } else if (signalType === "end") {
    writes.push(
      prisma.presence.updateMany({
        where: { id: fromId, pendingTo: toId },
        data: { pendingTo: null, pendingSince: null },
      }),
    );
  }

  // Busy transitions. Each busy row records its partner, so the pair can be
  // freed later even if one side leaves or is reaped (see /api/leave, /api/poll).
  // - accept: the connection is now active → mark BOTH peers busy, as partners.
  // - end / decline: free the pair, but only rows actually partnered with each
  //   other, so a stray one can't free anyone's call. Stray ones are normal: a
  //   cancelled request to someone now in another chat, or the auto-decline a
  //   user in a chat sends to a request that slipped in just before they
  //   accepted (#6). A decline before any accept frees nobody, as nobody is busy.
  if (signalType === "accept") {
    // Independent writes: no transactions over the PgBouncer pooler. A row
    // already in another chat is left alone: a late accept (the requester gave
    // up and connected elsewhere) must not overwrite that chat's partner. The
    // requester's client answers it with `end`, which frees the accepter.
    for (const [id, partnerId] of [
      [fromId, toId],
      [toId, fromId],
    ]) {
      writes.push(
        prisma.presence.updateMany({
          where: { id, OR: [{ busy: false }, { partnerId }] },
          data: { busy: true, partnerId },
        }),
      );
    }
  } else if (signalType === "end" || signalType === "decline") {
    writes.push(
      prisma.presence.updateMany({
        where: {
          OR: [
            { id: fromId, partnerId: toId },
            { id: toId, partnerId: fromId },
          ],
        },
        data: { busy: false, partnerId: null },
      }),
    );
  }
  await Promise.all(writes);

  // Only after the flags: the accepter's ICE (and, if its accept carried no answer, the requester's
  // late offer and the answer to it) need both rows to name each other as partners.
  await prisma.signal.create({
    data: { fromId, toId, type: signalType, payload: payloadStr },
  });

  return Response.json({ ok: true });
}

type ParsedBody =
  | { ok: true; toId: string; type: SignalType; payload: string | null }
  | { ok: false; error: Response };

// Validates `{ toId, type, payload? }` without touching the database.
async function parseBody(request: NextRequest, fromId: string): Promise<ParsedBody> {
  const invalid = (error: string): ParsedBody => ({
    ok: false,
    error: Response.json({ error }, { status: 400 }),
  });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return invalid("invalid body");
  }

  const { toId, type, payload } = (body ?? {}) as Record<string, unknown>;

  if (
    typeof toId !== "string" ||
    toId.length === 0 ||
    toId.length > MAX_ID ||
    toId === fromId
  ) {
    return invalid("invalid toId");
  }
  if (typeof type !== "string" || !VALID_TYPES.includes(type as SignalType)) {
    return invalid("invalid type");
  }
  if (
    payload !== undefined &&
    payload !== null &&
    (typeof payload !== "string" || payload.length > MAX_PAYLOAD)
  ) {
    return invalid("invalid payload");
  }
  return {
    ok: true,
    toId,
    type: type as SignalType,
    payload: typeof payload === "string" ? payload : null,
  };
}

type Party = {
  id: string;
  partnerId: string | null;
  pendingTo: string | null;
  pendingSince: Date | null;
};

// Whether `asker` has a request out to `target` that is still live at `now` (#26). The requester's
// cancel can be lost, so a request lapses on its own once its client would have given up. A
// request with no time (made before the column existed) counts as lapsed.
function asked(asker: Party, target: Party, now: number): boolean {
  return (
    asker.pendingTo === target.id &&
    asker.pendingSince !== null &&
    now - asker.pendingSince.getTime() < REQUEST_TTL_MS
  );
}

// Whether `from` may send `type` to `to` (#8): only along a pending request or
// an active chat, so a third party can't end a chat, flip busy flags or inject
// WebRTC signaling. Each allowance below is a path the client really takes.
function connected(type: SignalType, from: Party, to: Party, now: number): boolean {
  // What a request grants (an accept, the requester's offer and ICE) needs it live. Teardown along
  // it doesn't: a late cancel or decline grants nothing, frees only rows partnered with each other,
  // and clears the lapsed pendingTo.
  const theyAskedMe = asked(to, from, now);
  const iAskedThem = asked(from, to, now);
  const theyEverAskedMe = to.pendingTo === from.id;
  const iEverAskedThem = from.pendingTo === to.id;
  const partners = from.partnerId === to.id && to.partnerId === from.id;
  // One side is enough to end: a late accept can pair only the accepter (the
  // requester was already in another chat), and its `end` must free them.
  const eitherPartner = from.partnerId === to.id || to.partnerId === from.id;
  switch (type) {
    case "accept":
      return theyAskedMe;
    case "decline":
      // Also a busy user's auto-decline of a request that slipped in (#6), and
      // a decline between partners, which frees both.
      return theyEverAskedMe || partners;
    case "end":
      // Hang up (including the answer to a stray accept, which paired us), or
      // the requester's cancel / 30 s timeout. The target of a request answers
      // it with `decline`, never `end`.
      return eitherPartner || iEverAskedThem;
    case "offer":
    case "ice":
      // The requester's offer and ICE travel with its request (#24), so the target can answer the
      // moment it accepts. That sends the requester's own addresses only to the person it picked.
      // Nothing flows the other way before an accept: the target's answer rides in the accept.
      return partners || iAskedThem;
    case "answer":
      return partners;
    default:
      return false;
  }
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
