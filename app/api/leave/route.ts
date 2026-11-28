import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/leave — body { id }. Removes the presence row and any pending
// signals to/from this user. Called via navigator.sendBeacon on tab close, so
// the body may arrive as text — parse defensively.
export async function POST(request: NextRequest) {
  let id: string | undefined;
  try {
    const text = await request.text();
    id = text ? (JSON.parse(text)?.id as string | undefined) : undefined;
  } catch {
    id = undefined;
  }

  if (typeof id !== "string" || !id) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }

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
