import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { findCaller, isToken } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/leave — body { token }. Removes the caller's presence row and any
// pending signals to/from them. Called via navigator.sendBeacon on tab close, so
// the body may arrive as text — parse defensively. A beacon can't set headers,
// so the session token rides in the body; the caller is whoever it belongs to,
// never an id from the request (#8).
export async function POST(request: NextRequest) {
  let token: unknown;
  try {
    const text = await request.text();
    token = text ? JSON.parse(text)?.token : undefined;
  } catch {
    token = undefined;
  }

  if (!isToken(token)) {
    return Response.json({ error: "invalid token" }, { status: 400 });
  }
  // Nothing to do for a session that is already gone (reaped, or a repeated beacon).
  const caller = await findCaller(token);
  if (!caller) return Response.json({ ok: true });
  const id = caller.id;

  // Independent cleanup writes — no atomicity needed (and interactive
  // transactions are unreliable over a PgBouncer pooler).
  // Free whoever was in a chat with the leaver, or they'd stay busy (and
  // auto-decline every request) until they reload.
  const partners = await prisma.presence.findMany({
    where: { partnerId: id },
    select: { id: true },
  });
  await prisma.presence.updateMany({
    where: { partnerId: id },
    data: { busy: false, partnerId: null },
  });
  await prisma.signal.deleteMany({
    where: { OR: [{ toId: id }, { fromId: id }] },
  });
  // Tell each partner the chat is over, as if the leaver had pressed End, so
  // their next poll shows "Stranger disconnected." instead of a dead chat until
  // ICE fails ~16 s later (#5). Written after the delete above, which would
  // remove it, since it is a signal from the leaver.
  if (partners.length > 0) {
    await prisma.signal.createMany({
      data: partners.map((p) => ({ fromId: id, toId: p.id, type: "end", payload: null })),
    });
  }
  await prisma.presence.deleteMany({ where: { id } });

  return Response.json({ ok: true });
}
