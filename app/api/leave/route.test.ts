import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { POST } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;

function seed(id: string, partnerId: string | null = null) {
  db.presenceRows.push({
    id,
    lat: 51.5,
    lng: -0.1,
    busy: partnerId !== null,
    partnerId,
    lastSeen: new Date(),
  });
}

function leave(id: string) {
  // sendBeacon posts the JSON as text, which is what the route parses.
  return POST(
    new NextRequest("http://localhost/api/leave", {
      method: "POST",
      body: JSON.stringify({ id }),
    }),
  );
}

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
      expect.objectContaining({ fromId: "alice", toId: "bob", type: "end", payload: null }),
    ]);
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
  });

  it("leaving outside a chat writes no signal", async () => {
    seed("alice");
    seed("bob");

    await leave("alice");

    expect(db.signalRows).toEqual([]);
  });
});
