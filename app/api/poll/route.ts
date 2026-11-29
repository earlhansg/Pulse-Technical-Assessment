import type { NextRequest } from "next/server";
import { requestSignals } from "@/lib/departure";
import { prisma } from "@/lib/prisma";
import { STALE_MS, SIGNAL_TTL_MS } from "@/lib/presence";
import { rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { bearerToken, findCaller } from "@/lib/session";
import { OFFLINE_REASON, type PollResponse } from "@/lib/types";
import type { Signal as SignalRow } from "@prisma/client";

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

  // The rest doesn't depend on each other, so it runs together (#12): a handshake is three mailbox
  // trips, each waiting on a poll, and at ~250 ms per database round trip nine in a row made every
  // trip take seconds. Separate statements, not a transaction (none over the PgBouncer pooler).
  const results = await Promise.allSettled([
    // 1) Heartbeat — refresh lastSeen for the caller only. Refreshing every row
    // would keep users whose tab died alive forever, since the reaper below
    // would never find a stale row. The count tells the caller whether its row
    // still exists (another poll may have reaped it since the lookup above).
    prisma.presence.updateMany({
      where: { id },
      data: { lastSeen: new Date(now) },
    }),
    reap(id, staleCutoff),
    prisma.signal.deleteMany({ where: { createdAt: { lt: signalCutoff } } }),
    // Rate counters whose window is over (#9), so the table never holds more than a minute's worth.
    prisma.rateLimit.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }),
    // 3) Online peers, excluding self. The lastSeen filter already hides rows the reaper is removing.
    prisma.presence.findMany({
      where: {
        id: { not: id },
        lastSeen: { gte: staleCutoff },
      },
      select: { id: true, lat: true, lng: true, busy: true },
    }),
    drain(id),
  ]);
  const [heartbeat, reaped, , , peers, drained] = results;
  // The drain deletes what it returns, so once it has run, those rows must reach the caller: a
  // query beside it that failed degrades this poll instead of failing it, or an accept or offer
  // would be gone and the handshake would hang until a timeout. A failed drain deleted nothing (one
  // statement), and with nothing drained a failure fails the poll as before; the client retries.
  const failed = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
  if (drained.status === "rejected") throw drained.reason;
  const inbox = drained.value;
  if (failed.length > 0 && inbox.length === 0) throw failed[0];
  for (const reason of failed) console.error("poll: side query failed after a drain", reason);
  // The reaper just told this caller its partner is gone: deliver that now, not a poll later. If
  // this second drain fails, the `end` simply waits in the mailbox for the next poll.
  if (reaped.status === "fulfilled" && reaped.value.includes(id)) {
    inbox.push(...(await drain(id).catch(() => [])));
  }

  const response: PollResponse = {
    // A failed heartbeat says nothing about the row, which findCaller just saw: don't re-join.
    present: heartbeat.status === "fulfilled" ? heartbeat.value.count > 0 : true,
    // A failed peers read blanks the map for one poll, which beats losing the drained signals.
    peers: (peers.status === "fulfilled" ? peers.value : []).map((p) => ({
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

// 2) Reap stale presence rows (independent writes — no atomicity needed, and
// avoids transactions over a PgBouncer pooler). Each reaped user's chat partner
// is freed too, or they'd stay busy forever. The delete re-checks the cutoff so
// a user who heartbeated since our read survives, and only the partners of rows
// really gone are freed. The caller is never a candidate: its own heartbeat runs
// alongside this, so its row may still look stale here (a paused tab).
// Returns everyone who was told (partners, and both ends of their requests).
async function reap(callerId: string, staleCutoff: Date): Promise<string[]> {
  const stale = await prisma.presence.findMany({
    where: { id: { not: callerId }, lastSeen: { lt: staleCutoff } },
    select: { id: true, pendingTo: true },
  });
  if (stale.length === 0) return [];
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
  if (reapedIds.length === 0) return [];
  // A crashed tab sends no leave beacon, so tell each partner here, the
  // same way /api/leave does (#5), and the other end of each request (#16).
  const [partners, requests] = await Promise.all([
    prisma.presence.findMany({
      where: { partnerId: { in: reapedIds } },
      select: { id: true, partnerId: true },
    }),
    requestSignals(stale.filter((p) => !survived.has(p.id))),
  ]);
  const ends = partners.flatMap(({ id: toId, partnerId: fromId }) =>
    fromId ? [{ fromId, toId, type: "end", payload: OFFLINE_REASON }] : [],
  );
  const notices = [...ends, ...requests];
  if (notices.length > 0) await prisma.signal.createMany({ data: notices });
  await prisma.presence.updateMany({
    where: { partnerId: { in: reapedIds } },
    data: { busy: false, partnerId: null },
  });
  return notices.map((n) => n.toId);
}

// 4) Drain this user's mailbox in one statement: DELETE … RETURNING removes and
// returns the same rows at once, so a signal inserted meanwhile stays for the
// next poll, and two overlapping polls can never both deliver one (#12). The id
// is a bound parameter of the tagged template, never spliced into the SQL.
function drain(toId: string) {
  return prisma.$queryRaw<SignalRow[]>`
    WITH d AS (DELETE FROM "Signal" WHERE "toId" = ${toId} RETURNING *)
    SELECT * FROM d ORDER BY "createdAt" ASC`;
}
