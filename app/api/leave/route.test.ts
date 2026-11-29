import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { tokenFor, tokenHashFor } from "@/lib/testing/tokens";
import { OFFLINE_REASON } from "@/lib/types";
import { POST } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;

function seed(id: string, partnerId: string | null = null) {
  db.presenceRows.push({
    id,
    tokenHash: tokenHashFor(id),
    lat: 51.5,
    lng: -0.1,
    busy: partnerId !== null,
    partnerId,
    pendingTo: null,
    pendingSince: null,
    lastSeen: new Date(),
  });
}

function postLeave(body: unknown) {
  // sendBeacon posts the JSON as text, which is what the route parses.
  return POST(
    new NextRequest("http://localhost/api/leave", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
}

// A beacon can't set headers, so the session token rides in the body.
const leave = (id: string) => postLeave({ token: tokenFor(id) });

const row = (id: string) => db.presenceRows.find((r) => r.id === id);

describe("POST /api/leave", () => {
  beforeEach(() => db.reset());

  it("leaving mid-chat frees the partner and nobody else", async () => {
    seed("alice", "bob");
    seed("bob", "alice");
    seed("carol", "dave"); // an unrelated chat
    seed("dave", "carol");
    await db.signal.create({ data: { fromId: "carol", toId: "dave", type: "ice", payload: "x" } });

    const res = await leave("alice");

    expect(res.status).toBe(200);
    expect(row("alice")).toBeUndefined();
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
    expect(row("carol")).toMatchObject({ busy: true, partnerId: "dave" });
    expect(row("dave")).toMatchObject({ busy: true, partnerId: "carol" });
    // Only the leaver's signals are removed.
    expect(db.signalRows).toMatchObject([
      { fromId: "carol", toId: "dave" },
      { fromId: "alice", toId: "bob", type: "end" },
    ]);
  });

  // #5: without this, bob sat in a dead chat until ICE failed (~16 s), then saw a network error.
  it("leaving mid-chat tells the partner with an end signal, and nobody else", async () => {
    seed("alice", "bob");
    seed("bob", "alice");
    seed("carol");
    await db.signal.create({ data: { fromId: "alice", toId: "bob", type: "ice", payload: "x" } });

    await leave("alice");

    // The leaver's pending signals are gone, and the end is the only thing left for bob.
    expect(db.signalRows).toEqual([
      expect.objectContaining({ fromId: "alice", toId: "bob", type: "end", payload: OFFLINE_REASON }),
    ]);
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
  });

  it("leaving outside a chat writes no signal", async () => {
    seed("alice");
    seed("bob");

    await leave("alice");

    expect(db.signalRows).toEqual([]);
  });

  // Abuse case 5 (#8): knowing a user's id must not let anyone remove them from the map.
  it.each([
    ["the victim's id", { id: "bob" }],
    ["the victim's id as the token", { token: "bob" }],
    ["an unknown token", { token: tokenFor("mallory") }],
  ])("a leave with %s removes nobody", async (_, body) => {
    seed("alice", "bob");
    seed("bob", "alice");

    await postLeave(body);

    expect(db.presenceRows.map((r) => r.id)).toEqual(["alice", "bob"]);
    expect(row("bob")).toMatchObject({ busy: true, partnerId: "alice" });
    expect(db.signalRows).toEqual([]);
  });

  // #16: a request is recorded only on the requester's row (pendingTo), so leave must look there.
  it("leaving with a request out tells its target, as offline", async () => {
    seed("alice");
    seed("bob");
    Object.assign(row("alice")!, { pendingTo: "bob", pendingSince: new Date() });

    await leave("alice");

    expect(db.signalRows).toEqual([
      expect.objectContaining({ fromId: "alice", toId: "bob", type: "end", payload: OFFLINE_REASON }),
    ]);
  });

  it("leaving while someone waits on a request to you declines it as offline", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    Object.assign(row("bob")!, { pendingTo: "alice", pendingSince: new Date() });
    Object.assign(row("carol")!, { pendingTo: "dave", pendingSince: new Date() }); // unrelated

    await leave("alice");

    expect(db.signalRows).toEqual([
      expect.objectContaining({ fromId: "alice", toId: "bob", type: "decline", payload: OFFLINE_REASON }),
    ]);
  });

  // #16 (AC3): bob accepted, so alice's request became a chat, then bob left before alice polled.
  it("an accepter who leaves before the requester polls leaves them one offline end, no accept", async () => {
    seed("alice", "bob");
    seed("bob", "alice");
    await db.signal.create({ data: { fromId: "bob", toId: "alice", type: "accept", payload: "answer" } });

    await leave("bob");

    expect(db.signalRows).toEqual([
      expect.objectContaining({ fromId: "bob", toId: "alice", type: "end", payload: OFFLINE_REASON }),
    ]);
    expect(row("alice")).toMatchObject({ busy: false, partnerId: null });
  });

  it("rejects a leave without a token", async () => {
    expect((await postLeave({})).status).toBe(400);
    expect((await postLeave("not json")).status).toBe(400);
  });

  it("an unknown token is a harmless no-op, so a beacon after a reap doesn't error", async () => {
    expect((await postLeave({ token: tokenFor("ghost") })).status).toBe(200);
  });
});
