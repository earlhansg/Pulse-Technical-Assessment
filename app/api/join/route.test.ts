import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { hashToken } from "@/lib/session";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { POST } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;
const RAW = { lat: 51.5, lng: -0.12 };

async function join(body: Record<string, unknown>, token?: string) {
  const res = await POST(
    new NextRequest("http://localhost/api/join", {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    }),
  );
  return { status: res.status, body: await res.json() };
}

// The row a token belongs to.
const rowOf = (token: string) => db.presenceRows.find((r) => r.tokenHash === hashToken(token))!;
const dotOf = (token: string) => {
  const { lat, lng } = rowOf(token);
  return { lat, lng };
};

describe("POST /api/join", () => {
  beforeEach(() => db.reset());
  afterEach(() => vi.restoreAllMocks());

  it("stores only an offset dot and returns that dot", async () => {
    const { status, body } = await join(RAW);

    expect(status).toBe(200);
    expect(dotOf(body.token)).not.toEqual(RAW);
    expect({ lat: body.lat, lng: body.lng }).toEqual(dotOf(body.token));
  });

  it("issues a session token and a separate server-made handle; a body id is ignored", async () => {
    const { body } = await join({ id: "chosen-by-client", ...RAW });

    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = rowOf(body.token);
    expect(row.id).not.toBe("chosen-by-client");
    expect(row.id).not.toBe(body.token);
    // Only the hash is stored.
    expect(JSON.stringify(db.presenceRows)).not.toContain(body.token);
  });

  // Abuse case 4 (#8): knowing a user's id must not let anyone move their dot.
  it("joining with a victim's handle in the body leaves the victim's dot alone", async () => {
    const victim = (await join(RAW)).body;
    const victimId = rowOf(victim.token).id;

    const attacker = (await join({ id: victimId, lat: -33.9, lng: 18.4 })).body;

    expect(dotOf(victim.token)).toEqual({ lat: victim.lat, lng: victim.lng });
    expect(rowOf(attacker.token).id).not.toBe(victimId);
    expect(db.presenceRows).toHaveLength(2);
  });

  it("a join with the caller's own valid token updates that row and keeps the token", async () => {
    const first = (await join(RAW)).body;
    const handle = rowOf(first.token).id;

    const again = (await join({ lat: first.lat, lng: first.lng, restore: true }, first.token)).body;

    expect(again.token).toBe(first.token);
    expect(db.presenceRows).toHaveLength(1);
    expect(rowOf(first.token).id).toBe(handle);
  });

  // A re-join after being reaped must not reveal a new random offset: averaging many offsets
  // would converge on the real location (#3). The reaped row took the token with it, so the
  // server starts a new session, at the dot the client kept.
  it("restore with a reaped session's token puts back the same dot in a new session", async () => {
    const first = (await join(RAW)).body;
    db.reset(); // reaped

    vi.spyOn(Math, "random").mockReturnValue(0.9); // a fresh offset would land elsewhere
    const again = (await join({ lat: first.lat, lng: first.lng, restore: true }, first.token)).body;

    expect({ lat: again.lat, lng: again.lng }).toEqual({ lat: first.lat, lng: first.lng });
    expect(again.token).not.toBe(first.token);
    expect(dotOf(again.token)).toEqual({ lat: first.lat, lng: first.lng });
  });

  it("anything but restore: true is treated as raw coordinates", async () => {
    const { body } = await join({ ...RAW, restore: "true" });
    expect(dotOf(body.token)).not.toEqual(RAW);
  });

  it("rejects invalid coordinates on restore too", async () => {
    const { status } = await join({ lat: 91, lng: 0, restore: true });
    expect(status).toBe(400);
    expect(db.presenceRows).toHaveLength(0);
  });
});

describe("POST /api/join rate limit (#9)", () => {
  const T0 = new Date("2026-11-29T12:00:00Z").getTime();

  beforeEach(() => {
    db.reset();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  const joinFrom = (ip: string) =>
    POST(
      new NextRequest("http://localhost/api/join", {
        method: "POST",
        body: JSON.stringify(RAW),
        headers: { "content-type": "application/json", "x-real-ip": ip },
      }),
    );

  it("one IP past the limit gets 429 and creates no dot, while another IP still joins", async () => {
    for (let i = 0; i < RATE_LIMITS.join; i++) {
      expect((await joinFrom("203.0.113.7")).status).toBe(200);
    }
    expect(db.presenceRows).toHaveLength(RATE_LIMITS.join);

    const refused = await joinFrom("203.0.113.7");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(db.presenceRows).toHaveLength(RATE_LIMITS.join);

    expect((await joinFrom("198.51.100.4")).status).toBe(200);
    expect(db.presenceRows).toHaveLength(RATE_LIMITS.join + 1);
  });

  it("never stores the raw IP", async () => {
    await joinFrom("203.0.113.7");

    expect(db.rateLimitRows).toHaveLength(1);
    expect(JSON.stringify(db.rateLimitRows)).not.toContain("203.0.113.7");
  });
});
