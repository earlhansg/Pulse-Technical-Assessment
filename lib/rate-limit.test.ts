import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { hashToken } from "@/lib/session";
import { HANDSHAKE_POLL_INTERVAL_MS } from "./presence";
import { RATE_LIMITS, RATE_WINDOW_MS, clientKey, rateLimit, tooManyRequests } from "./rate-limit";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;
// The start of a window, so "+ RATE_WINDOW_MS" is exactly the next one.
const T0 = 1_000 * RATE_WINDOW_MS;

async function callTimes(n: number, subject: string, now: number) {
  const results = [];
  for (let i = 0; i < n; i++) results.push(await rateLimit("signal", subject, now));
  return results;
}

describe("rateLimit", () => {
  beforeEach(() => db.reset());

  it("allows the route's limit within a window and refuses the next call", async () => {
    const max = RATE_LIMITS.signal;
    const allowed = await callTimes(max, "alice", T0);
    expect(allowed.every((r) => r.ok)).toBe(true);
    expect(allowed).toHaveLength(max);

    const refused = await rateLimit("signal", "alice", T0 + 10_000);
    // 50 s left in the window that started at T0.
    expect(refused).toEqual({ ok: false, retryAfterS: 50 });
  });

  // #12: a client polls every 300 ms (from poll start) while a request is out, and a request can
  // be re-sent right after the last one timed out, so that cadence can last a whole window.
  it("never refuses a client that polls at the handshake cadence for a whole window", async () => {
    const polls = RATE_WINDOW_MS / HANDSHAKE_POLL_INTERVAL_MS;
    for (let i = 0; i < polls; i++) {
      expect(await rateLimit("poll", "alice", T0 + i * HANDSHAKE_POLL_INTERVAL_MS)).toEqual({ ok: true });
    }
    // And still twice that, as for every route: headroom for a retry burst, refusal only for a script.
    expect(RATE_LIMITS.poll).toBeGreaterThanOrEqual(2 * polls);
  });

  it("starts counting again in the next window", async () => {
    await callTimes(RATE_LIMITS.signal + 1, "alice", T0);

    expect(await rateLimit("signal", "alice", T0 + RATE_WINDOW_MS)).toEqual({ ok: true });
  });

  it("keeps callers and routes apart", async () => {
    await callTimes(RATE_LIMITS.signal, "alice", T0);
    expect((await rateLimit("signal", "alice", T0)).ok).toBe(false);

    expect((await rateLimit("signal", "bob", T0)).ok).toBe(true);
    expect((await rateLimit("poll", "alice", T0)).ok).toBe(true);
  });

  it("gives each counter an expiry at the end of its window, so the sweep can reap it", async () => {
    await rateLimit("poll", "alice", T0 + 5_000);

    expect(db.rateLimitRows).toHaveLength(1);
    expect(db.rateLimitRows[0].count).toBe(1);
    expect(db.rateLimitRows[0].expiresAt.getTime()).toBe(T0 + RATE_WINDOW_MS);
  });
});

describe("clientKey", () => {
  const req = (headers: Record<string, string>) => new Request("http://localhost/api/join", { headers });

  it("is a SHA-256 of the client IP, never the raw IP", () => {
    const key = clientKey(req({ "x-real-ip": "203.0.113.7" }));

    expect(key).toBe(hashToken("203.0.113.7"));
    expect(key).not.toContain("203.0.113.7");
  });

  it("falls back to the first x-forwarded-for hop, which is the client", () => {
    expect(clientKey(req({ "x-forwarded-for": "198.51.100.4, 10.0.0.1" }))).toBe(hashToken("198.51.100.4"));
  });

  it("tells different IPs apart, and shares one bucket when no IP header is set", () => {
    const a = clientKey(req({ "x-real-ip": "203.0.113.7" }));
    const b = clientKey(req({ "x-real-ip": "203.0.113.8" }));

    expect(a).not.toBe(b);
    expect(clientKey(req({}))).toBe(clientKey(req({})));
    expect(clientKey(req({}))).not.toBe(a);
  });
});

describe("tooManyRequests", () => {
  it("is a 429 with Retry-After", async () => {
    const res = tooManyRequests(42);

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("42");
    expect(await res.json()).toEqual({ error: "too many requests" });
  });
});
