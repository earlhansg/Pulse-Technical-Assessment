import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { POLL_INTERVAL_MS, STALE_MS } from "@/lib/presence";
import { RATE_LIMITS, RATE_WINDOW_MS } from "@/lib/rate-limit";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { authAs, tokenHashFor } from "@/lib/testing/tokens";
import type { PollResponse } from "@/lib/types";
import { GET } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;
const T0 = new Date("2026-11-29T12:00:00Z").getTime();

function seed(id: string) {
  db.presenceRows.push({ id, tokenHash: tokenHashFor(id), lat: 51.5, lng: -0.1, busy: false, partnerId: null, pendingTo: null, lastSeen: new Date(Date.now()) });
}

const pollRaw = (id: string, query = "") =>
  GET(new NextRequest(`http://localhost/api/poll${query}`, { headers: authAs(id) }));

async function pollAs(id: string): Promise<PollResponse> {
  const res = await pollRaw(id);
  expect(res.status).toBe(200);
  return res.json();
}

describe("GET /api/poll", () => {
  beforeEach(() => {
    db.reset();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reaps a user who stopped polling while others keep polling", async () => {
    seed("alice");
    seed("bob"); // bob's tab dies here: he never polls or leaves

    let peers: string[] = [];
    for (let t = 0; t <= 2 * STALE_MS; t += POLL_INTERVAL_MS) {
      vi.setSystemTime(T0 + t);
      peers = (await pollAs("alice")).peers.map((p) => p.id);
    }

    expect(peers).not.toContain("bob");
    expect(db.presenceRows.map((r) => r.id)).toEqual(["alice"]);
  });

  it("keeps a silent user visible up to STALE_MS and drops them by the next poll", async () => {
    seed("alice");
    seed("bob"); // bob goes silent at T0

    const bobVisibleAt = async (t: number) => {
      vi.setSystemTime(T0 + t);
      return (await pollAs("alice")).peers.some((p) => p.id === "bob");
    };

    expect(await bobVisibleAt(STALE_MS)).toBe(true);
    expect(await bobVisibleAt(STALE_MS + POLL_INTERVAL_MS)).toBe(false);
  });

  it("a poll refreshes only the caller's lastSeen", async () => {
    seed("alice");
    seed("bob");

    vi.setSystemTime(T0 + 5_000);
    await pollAs("alice");

    const lastSeen = (id: string) => db.presenceRows.find((r) => r.id === id)!.lastSeen.getTime();
    expect(lastSeen("alice")).toBe(T0 + 5_000);
    expect(lastSeen("bob")).toBe(T0);
  });

  // A reaped row takes its token hash with it, so the caller's token no longer proves anything:
  // the poll is refused (401) and the client re-joins (#8; it was `present: false` before).
  it("refuses a caller once they have been reaped, and reports present:true otherwise", async () => {
    seed("alice");
    seed("bob");
    expect((await pollAs("alice")).present).toBe(true);

    // alice was reaped (or kicked) while other users are still online
    db.presenceRows.splice(db.presenceRows.findIndex((r) => r.id === "alice"), 1);
    expect((await pollRaw("alice")).status).toBe(401);
  });

  it("a caller reaped by someone else's poll is refused on its next poll", async () => {
    seed("alice");
    seed("bob");

    vi.setSystemTime(T0 + STALE_MS + 1);
    await pollAs("alice"); // reaps bob, who paused for longer than STALE_MS

    expect((await pollRaw("bob")).status).toBe(401);
  });

  // The heartbeat runs before the reaper, so a late caller whose row nobody has reaped yet is
  // simply refreshed rather than told to re-join.
  it("a late caller whose row was not reaped yet stays present", async () => {
    seed("bob");

    vi.setSystemTime(T0 + STALE_MS + 1);
    expect((await pollAs("bob")).present).toBe(true);
    expect(db.presenceRows.map((r) => r.id)).toEqual(["bob"]);
  });

  it("frees the chat partner of a reaped user, and only them", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    seed("dave");
    const pair = (a: string, b: string) => {
      Object.assign(db.presenceRows.find((r) => r.id === a)!, { busy: true, partnerId: b });
      Object.assign(db.presenceRows.find((r) => r.id === b)!, { busy: true, partnerId: a });
    };
    pair("alice", "bob"); // bob's tab dies mid-chat
    pair("carol", "dave"); // an unrelated chat that keeps polling

    // Everyone but bob keeps polling.
    vi.setSystemTime(T0 + STALE_MS / 2);
    for (const id of ["alice", "carol", "dave"]) await pollAs(id);
    vi.setSystemTime(T0 + STALE_MS + 1);
    const peers = (await pollAs("alice")).peers;

    expect(peers.map((p) => p.id)).not.toContain("bob");
    const row = (id: string) => db.presenceRows.find((r) => r.id === id);
    expect(row("alice")).toMatchObject({ busy: false, partnerId: null });
    expect(row("carol")).toMatchObject({ busy: true, partnerId: "dave" });
    expect(peers.find((p) => p.id === "dave")).toMatchObject({ busy: true });
  });

  // #5: a crashed tab sends no leave beacon, so the reaper is the only one who can tell the partner.
  it("tells the chat partner of a reaped user with an end signal, and only them", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    seed("dave");
    const pair = (a: string, b: string) => {
      Object.assign(db.presenceRows.find((r) => r.id === a)!, { busy: true, partnerId: b });
      Object.assign(db.presenceRows.find((r) => r.id === b)!, { busy: true, partnerId: a });
    };
    pair("alice", "bob"); // bob's tab dies mid-chat
    pair("carol", "dave");

    vi.setSystemTime(T0 + STALE_MS / 2);
    for (const id of ["alice", "carol", "dave"]) await pollAs(id);
    vi.setSystemTime(T0 + STALE_MS + 1);
    const aliceSignals = (await pollAs("alice")).signals;

    expect(aliceSignals).toEqual([
      expect.objectContaining({ fromId: "bob", toId: "alice", type: "end" }),
    ]);
    expect((await pollAs("carol")).signals).toEqual([]);
    expect((await pollAs("dave")).signals).toEqual([]);
  });

  it("spares a user who heartbeats between the reaper's read and its delete", async () => {
    seed("alice");
    seed("bob");
    Object.assign(db.presenceRows[0], { busy: true, partnerId: "bob" });
    Object.assign(db.presenceRows[1], { busy: true, partnerId: "alice" });

    vi.setSystemTime(T0 + STALE_MS + 1);
    // alice's reaper reads bob as stale, then bob's own poll lands before the delete.
    const findMany = db.presence.findMany.bind(db.presence);
    vi.spyOn(db.presence, "findMany").mockImplementationOnce(async (args) => {
      const stale = await findMany(args);
      db.presenceRows.find((r) => r.id === "bob")!.lastSeen = new Date(Date.now());
      return stale;
    });
    await pollAs("alice");

    const row = (id: string) => db.presenceRows.find((r) => r.id === id);
    expect(row("bob")).toBeDefined();
    expect(row("alice")).toMatchObject({ busy: true, partnerId: "bob" });
    // bob was not reaped, so alice must not be told he left.
    expect(db.signalRows).toEqual([]);
  });

  it("rejects a poll without a session token", async () => {
    const res = await GET(new NextRequest("http://localhost/api/poll"));
    expect(res.status).toBe(401);
  });

  // Abuse case 2 (#8): knowing a user's id must not let anyone read or drain their mailbox.
  it("a victim's id in the query reads nothing, with or without someone else's token", async () => {
    seed("bob");
    seed("mallory");
    db.signalRows.push({ id: "s1", fromId: "alice", toId: "bob", type: "request", payload: null, createdAt: new Date() });

    const anon = await GET(new NextRequest("http://localhost/api/poll?id=bob"));
    expect(anon.status).toBe(401);
    const asMallory: PollResponse = await (await pollRaw("mallory", "?id=bob")).json();
    expect(asMallory.signals).toEqual([]);

    expect(db.signalRows).toHaveLength(1);
    expect((await pollAs("bob")).signals).toEqual([expect.objectContaining({ id: "s1", toId: "bob" })]);
  });

  // Abuse case 1 (#8): every client sees every peer's id, so the id must grant nothing.
  it("peers carry only a public handle and the dot, and a handle used as a token is refused", async () => {
    seed("alice");
    seed("bob");

    const { peers } = await pollAs("alice");
    expect(peers).toEqual([{ id: "bob", lat: 51.5, lng: -0.1, busy: false }]);

    const withHandle = await GET(
      new NextRequest("http://localhost/api/poll", { headers: { authorization: `Bearer ${peers[0].id}` } }),
    );
    expect(withHandle.status).toBe(401);
    expect(db.presenceRows.find((r) => r.id === "bob")!.lastSeen.getTime()).toBe(T0);
  });
});

describe("GET /api/poll rate limit (#9)", () => {
  beforeEach(() => {
    db.reset();
    vi.useFakeTimers();
    vi.setSystemTime(T0); // T0 starts a rate window
  });
  afterEach(() => vi.useRealTimers());

  it("past the limit a poll gets 429 and writes nothing: no heartbeat, no drain", async () => {
    seed("alice");
    for (let i = 0; i < RATE_LIMITS.poll; i++) await pollAs("alice");
    vi.setSystemTime(T0 + 1_000);
    db.signalRows.push({ id: "s1", fromId: "bob", toId: "alice", type: "request", payload: null, createdAt: new Date() });

    const res = await pollRaw("alice");

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("59");
    expect(db.presenceRows[0].lastSeen.getTime()).toBe(T0);
    expect(db.signalRows).toHaveLength(1);
  });

  it("the next window serves polls again", async () => {
    seed("alice");
    for (let i = 0; i <= RATE_LIMITS.poll; i++) await pollRaw("alice");

    vi.setSystemTime(T0 + RATE_WINDOW_MS);
    expect((await pollRaw("alice")).status).toBe(200);
  });

  it("the sweep reaps counters whose window is over, and keeps live ones", async () => {
    db.rateLimitRows.push(
      { key: "join:old", count: 30, expiresAt: new Date(T0 - 1) },
      { key: "join:live", count: 1, expiresAt: new Date(T0 + RATE_WINDOW_MS) },
    );
    seed("alice");

    await pollAs("alice");

    const keys = db.rateLimitRows.map((r) => r.key);
    expect(keys).not.toContain("join:old");
    expect(keys).toContain("join:live");
  });
});
