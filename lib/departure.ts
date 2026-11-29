// What the server tells the people at the other end of a pending request when a user leaves or is
// reaped (#16), so nobody is left looking at a prompt or "Requesting…" for someone who is gone.
// A request is recorded only on the requester's row (`pendingTo`), not as a partner link, so the
// partner `end` that leave and the reaper already send (#5) never reaches these people.
import { prisma } from "@/lib/prisma";
import { OFFLINE_REASON } from "@/lib/types";

type Leaver = { id: string; pendingTo: string | null };
type SignalData = { fromId: string; toId: string; type: string; payload: string | null };

// - The target of a leaver's request gets `end`, which closes "A stranger wants to connect".
// - Whoever has a request out to a leaver gets `decline`, which ends their "Requesting…".
// Both carry OFFLINE_REASON so the client can say "They went offline." A lapsed request (#26) is
// told too: the client ignores a signal from anyone it isn't dealing with, and a prompt still open
// for a lapsed request should close. Nobody is told about another leaver: they are gone as well.
export async function requestSignals(leavers: Leaver[]): Promise<SignalData[]> {
  if (leavers.length === 0) return [];
  const ids = leavers.map((l) => l.id);
  const gone = new Set(ids);
  const waiting = await prisma.presence.findMany({
    where: { pendingTo: { in: ids } },
    select: { id: true, pendingTo: true },
  });
  const ends = leavers.flatMap(({ id, pendingTo }) =>
    pendingTo && !gone.has(pendingTo) ? [offline(id, pendingTo, "end")] : [],
  );
  const declines = waiting.flatMap(({ id, pendingTo }) =>
    pendingTo && !gone.has(id) ? [offline(pendingTo, id, "decline")] : [],
  );
  return [...ends, ...declines];
}

function offline(fromId: string, toId: string, type: "end" | "decline"): SignalData {
  return { fromId, toId, type, payload: OFFLINE_REASON };
}
