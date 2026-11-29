import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { bearerToken, findCaller, hashToken, newToken } from "./session";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;

const withAuth = (value?: string) =>
  new Request("http://localhost/api/poll", value ? { headers: { authorization: value } } : {});

describe("session tokens", () => {
  beforeEach(() => db.reset());

  it("newToken is 32 random bytes as base64url, different every time", () => {
    const a = newToken();
    const b = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, "base64url")).toHaveLength(32);
    expect(a).not.toBe(b);
  });

  it("hashToken is the sha256 hex of the token, never the token itself", () => {
    const token = newToken();
    expect(hashToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hashToken(token)).not.toContain(token);
  });

  it("bearerToken reads only a well-formed `Bearer <token>` header", () => {
    const token = newToken();
    expect(bearerToken(withAuth(`Bearer ${token}`))).toBe(token);
    expect(bearerToken(withAuth())).toBeNull();
    expect(bearerToken(withAuth(token))).toBeNull();
    expect(bearerToken(withAuth(`Basic ${token}`))).toBeNull();
    expect(bearerToken(withAuth("Bearer short"))).toBeNull();
    expect(bearerToken(withAuth(`Bearer ${token}x`))).toBeNull();
  });

  it("findCaller finds the row by the token's hash, and nothing for another token", async () => {
    const token = newToken();
    db.presenceRows.push({
      id: "handle-alice",
      tokenHash: hashToken(token),
      lat: 1,
      lng: 2,
      busy: false,
      partnerId: null,
      pendingTo: null,
      pendingSince: null,
      lastSeen: new Date(),
    });

    expect((await findCaller(token))?.id).toBe("handle-alice");
    expect(await findCaller(newToken())).toBeNull();
    expect(await findCaller(null)).toBeNull();
    // The public handle is not a credential.
    expect(await findCaller("handle-alice")).toBeNull();
  });
});
