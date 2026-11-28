import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { POST } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;
const ID = "session-alice";
const RAW = { lat: 51.5, lng: -0.12 };

async function join(body: Record<string, unknown>) {
  const res = await POST(
    new NextRequest("http://localhost/api/join", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
  );
  return { status: res.status, body: await res.json() };
}

const stored = () => {
  const { lat, lng } = db.presenceRows.find((r) => r.id === ID)!;
  return { lat, lng };
};

describe("POST /api/join", () => {
  beforeEach(() => db.reset());
  afterEach(() => vi.restoreAllMocks());

  it("stores only an offset dot and returns that dot", async () => {
    const { status, body } = await join({ id: ID, ...RAW });

    expect(status).toBe(200);
    expect(stored()).not.toEqual(RAW);
    expect({ lat: body.lat, lng: body.lng }).toEqual(stored());
  });

  // A re-join after being reaped (possibly forced by someone else's leave call) must not reveal a
  // new random offset: averaging many offsets would converge on the real location.
  it("restore puts back the same dot instead of drawing a new offset", async () => {
    const first = (await join({ id: ID, ...RAW })).body;
    db.reset(); // reaped

    vi.spyOn(Math, "random").mockReturnValue(0.9); // a fresh offset would land elsewhere
    const again = (await join({ id: ID, lat: first.lat, lng: first.lng, restore: true })).body;

    expect({ lat: again.lat, lng: again.lng }).toEqual({ lat: first.lat, lng: first.lng });
    expect(stored()).toEqual({ lat: first.lat, lng: first.lng });
  });

  it("anything but restore: true is treated as raw coordinates", async () => {
    await join({ id: ID, ...RAW, restore: "true" });
    expect(stored()).not.toEqual(RAW);
  });

  it("rejects invalid coordinates on restore too", async () => {
    const { status } = await join({ id: ID, lat: 91, lng: 0, restore: true });
    expect(status).toBe(400);
    expect(db.presenceRows).toHaveLength(0);
  });
});
