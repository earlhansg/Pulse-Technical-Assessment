import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { STALE_MS, SIGNAL_TTL_MS } from "@/lib/presence";
import { rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { bearerToken, findCaller } from "@/lib/session";
import type { PollResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/poll with `Authorization: Bearer <token>` — the single endpoint that drives the live map.
// It (1) heartbeats the caller, (2) reaps stale presence + orphan signals,
// (3) returns the filtered online peers, and (4) drains this user's mailbox.
// The caller is whoever the token belongs to, never an id from the request (#8). A token whose row
// is gone (reaped after a pause, or left) gets 401, and the client re-joins.
export async function GET(request: NextRequest) {
  const caller = await findCaller(bearerToken(request));
  if (!caller) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const id = caller.id;
  // Before any write (#9): a refused poll doesn't heartbeat or drain. The limit is well above
  // the client's cadence, so only a looping script reaches it.
  const limit = await rateLimit("poll", id);
  if (!limit.ok) return tooManyRequests(limit.retryAfterS);

  const now = Date.now();
  const staleCutoff = new Date(now - STALE_MS);
  const signalCutoff = new Date(now - SIGNAL_TTL_MS);

  // 1) Heartbeat — refresh lastSeen for the caller only. Refreshing every row
  // would keep users whose tab died alive forever, since the reaper below
  // would never find a stale row. The count tells the caller whether its row
  // still exists (another poll may have reaped it since the lookup above).
  const { count } = await prisma.presence.updateMany({
    where: { id },
    data: { lastSeen: new Date(now) },
  });

  // 2) Reap stale presence rows and orphaned signals (independent writes —
  // no atomicity needed, and avoids transactions over a PgBouncer pooler).
  // Each reaped user's chat partner is freed too, or they'd stay busy forever.
  // The delete re-checks the cutoff so a user who heartbeated since our read
  // survives, and only the partners of rows really gone are freed.
  const stale = await prisma.presence.findMany({
    where: { lastSeen: { lt: staleCutoff } },
    select: { id: true },
  });
  if (stale.length > 0) {
    const staleIds = stale.map((p) => p.id);
    await prisma.presence.deleteMany({
      where: { id: { in: staleIds }, lastSeen: { lt: staleCutoff } },
    });
    const survivors = await prisma.presence.findMany({
      where: { id: { in: staleIds } },
      select: { id: true },
    });
    const survived = new Set(survivors.map((p) => p.id));
    const reapedIds = staleIds.filter((id) => !survived.has(id));
    if (reapedIds.length > 0) {
      // A crashed tab sends no leave beacon, so tell each partner here, the
      // same way /api/leave does (#5).
      const partners = await prisma.presence.findMany({
        where: { partnerId: { in: reapedIds } },
        select: { id: true, partnerId: true },
      });
      const ends = partners.flatMap(({ id: toId, partnerId: fromId }) =>
        fromId ? [{ fromId, toId, type: "end", payload: null }] : [],
      );
      if (ends.length > 0) await prisma.signal.createMany({ data: ends });
      await prisma.presence.updateMany({
        where: { partnerId: { in: reapedIds } },
        data: { busy: false, partnerId: null },
      });
    }
  }
  await prisma.signal.deleteMany({ where: { createdAt: { lt: signalCutoff } } });
  // Rate counters whose window is over (#9), so the table never holds more than a minute's worth.
  await prisma.rateLimit.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });

  // 3) Online peers, excluding self.
  const peers = await prisma.presence.findMany({
    where: {
      id: { not: id },
      lastSeen: { gte: staleCutoff },
    },
    select: { id: true, lat: true, lng: true, busy: true },
  });

  // 4) Drain this user's mailbox: read, then delete exactly what we read so a
  // concurrently-inserted signal is never lost.
  const inbox = await prisma.signal.findMany({
    where: { toId: id },
    orderBy: { createdAt: "asc" },
  });
  if (inbox.length > 0) {
    await prisma.signal.deleteMany({
      where: { id: { in: inbox.map((s) => s.id) } },
    });
  }

  const response: PollResponse = {
    present: count > 0,
    peers: peers.map((p) => ({
      id: p.id,
      lat: p.lat,
      lng: p.lng,
      busy: p.busy,
    })),
    signals: inbox.map((s) => ({
      id: s.id,
      fromId: s.fromId,
      toId: s.toId,
      type: s.type as PollResponse["signals"][number]["type"],
      payload: s.payload,
      createdAt: s.createdAt.toISOString(),
    })),
  };

  return Response.json(response);
}
