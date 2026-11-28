import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { DECLINE_OFFLINE } from "@/lib/types";
import { POST } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;

function seed(id: string, busy = false) {
  db.presenceRows.push({ id, lat: 51.5, lng: -0.1, busy, lastSeen: new Date() });
}

function send(body: Record<string, unknown>) {
  return POST(
    new NextRequest("http://localhost/api/signal", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
  );
}

describe("POST /api/signal request", () => {
  beforeEach(() => db.reset());

  it("a request to a user who is gone is auto-declined as offline", async () => {
    seed("alice"); // bob was reaped: no presence row

    const res = await send({ fromId: "alice", toId: "bob", type: "request" });

    expect(await res.json()).toEqual({ ok: true, autoDeclined: true });
    expect(db.signalRows).toMatchObject([
      { fromId: "bob", toId: "alice", type: "decline", payload: DECLINE_OFFLINE },
    ]);
  });

  it("a request to a busy user is auto-declined without the offline reason", async () => {
    seed("alice");
    seed("bob", true);

    await send({ fromId: "alice", toId: "bob", type: "request" });

    expect(db.signalRows).toMatchObject([
      { fromId: "bob", toId: "alice", type: "decline", payload: null },
    ]);
  });

  it("a request to an idle user is delivered", async () => {
    seed("alice");
    seed("bob");

    const res = await send({ fromId: "alice", toId: "bob", type: "request" });

    expect(await res.json()).toEqual({ ok: true });
    expect(db.signalRows).toMatchObject([{ fromId: "alice", toId: "bob", type: "request" }]);
  });
});
