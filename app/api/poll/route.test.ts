import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { POLL_INTERVAL_MS, STALE_MS } from "@/lib/presence";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import type { PollResponse } from "@/lib/types";
import { GET } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;
const T0 = new Date("2026-11-29T12:00:00Z").getTime();

function seed(id: string) {
  db.presenceRows.push({ id, lat: 51.5, lng: -0.1, busy: false, partnerId: null, lastSeen: new Date(Date.now()) });
}

async function pollAs(id: string): Promise<PollResponse> {
  const res = await GET(new NextRequest(`http://localhost/api/poll?id=${id}`));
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

  it("reports present:false once the caller has been reaped, true otherwise", async () => {
    seed("alice");
    seed("bob");
    expect((await pollAs("alice")).present).toBe(true);

    // alice was reaped (or kicked) while other users are still online
    db.presenceRows.splice(db.presenceRows.findIndex((r) => r.id === "alice"), 1);
    expect((await pollAs("alice")).present).toBe(false);
  });

  it("a caller reaped by someone else's poll gets present:false on its next poll", async () => {
    seed("alice");
    seed("bob");

    vi.setSystemTime(T0 + STALE_MS + 1);
    await pollAs("alice"); // reaps bob, who paused for longer than STALE_MS

    expect((await pollAs("bob")).present).toBe(false);
  });

  // The heartbeat runs before the reaper, so a late caller whose row nobody has reaped yet is
  // simply refreshed rather than told to re-join.
  it("a late caller whose row was not reaped yet stays present", async () => {
    seed("bob");

    vi.setSystemTime(T0 + STALE_MS + 1);
    expect((await pollAs("bob")).present).toBe(true);
    expect(db.presenceRows.map((r) => r.id)).toEqual(["bob"]);
  });

  it("rejects a poll without an id", async () => {
    const res = await GET(new NextRequest("http://localhost/api/poll"));
    expect(res.status).toBe(400);
  });
});
