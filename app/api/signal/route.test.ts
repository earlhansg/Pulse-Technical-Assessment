import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { authAs, tokenHashFor } from "@/lib/testing/tokens";
import { DECLINE_OFFLINE } from "@/lib/types";
import { POST } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;

function seed(id: string, busy = false) {
  db.presenceRows.push({ id, tokenHash: tokenHashFor(id), lat: 51.5, lng: -0.1, busy, partnerId: null, lastSeen: new Date() });
}

function post(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("http://localhost/api/signal", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...headers },
    }),
  );
}

// Sends as `fromId`: the caller is named by their session token, never by a body field.
function send({ fromId, ...body }: { fromId: string } & Record<string, unknown>) {
  return post(body, authAs(fromId));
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

describe("POST /api/signal busy lifecycle", () => {
  beforeEach(() => db.reset());

  const row = (id: string) => db.presenceRows.find((r) => r.id === id);

  async function connect(a: string, b: string) {
    await send({ fromId: a, toId: b, type: "request" });
    await send({ fromId: b, toId: a, type: "accept" });
  }

  it("accept marks both users busy with each other as partner", async () => {
    seed("alice");
    seed("bob");

    await connect("alice", "bob");

    expect(row("alice")).toMatchObject({ busy: true, partnerId: "bob" });
    expect(row("bob")).toMatchObject({ busy: true, partnerId: "alice" });
  });

  it.each(["alice", "bob"])(
    "when %s ends the chat, both are free and a third user can connect",
    async (ender) => {
      seed("alice");
      seed("bob");
      seed("carol");
      await connect("alice", "bob");

      const other = ender === "alice" ? "bob" : "alice";
      await send({ fromId: ender, toId: other, type: "end" });

      expect(row("alice")).toMatchObject({ busy: false, partnerId: null });
      expect(row("bob")).toMatchObject({ busy: false, partnerId: null });

      db.signalRows.length = 0;
      const res = await send({ fromId: "carol", toId: "bob", type: "request" });
      expect(await res.json()).toEqual({ ok: true });
      expect(db.signalRows).toMatchObject([{ fromId: "carol", toId: "bob", type: "request" }]);
    },
  );

  it("an end racing an accept (requester timed out) leaves nobody busy", async () => {
    seed("alice");
    seed("bob");
    // bob accepts just as alice's 30 s request timer sends end.
    await connect("alice", "bob");
    await send({ fromId: "alice", toId: "bob", type: "end" });

    expect(row("alice")).toMatchObject({ busy: false, partnerId: null });
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
  });

  it("a cancelled request (no accept) leaves nobody busy and still tells the target", async () => {
    seed("alice");
    seed("bob");

    await send({ fromId: "alice", toId: "bob", type: "request" });
    await send({ fromId: "alice", toId: "bob", type: "end" });

    expect(row("alice")).toMatchObject({ busy: false, partnerId: null });
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
    expect(db.signalRows.map((s) => s.type)).toEqual(["request", "end"]);
  });

  it("a decline clears the partner along with busy", async () => {
    seed("alice");
    seed("bob");
    await connect("alice", "bob");

    await send({ fromId: "bob", toId: "alice", type: "decline" });

    expect(row("alice")).toMatchObject({ busy: false, partnerId: null });
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
  });

  it("a user mid-call who declines a stray request stays busy, and the next request is auto-declined", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    seed("dave");
    // carol's request lands before bob accepts alice, so it passes the busy check.
    await send({ fromId: "alice", toId: "bob", type: "request" });
    await send({ fromId: "carol", toId: "bob", type: "request" });
    await send({ fromId: "bob", toId: "alice", type: "accept" });

    // bob's client is no longer idle, so it auto-declines carol (page.tsx).
    await send({ fromId: "bob", toId: "carol", type: "decline" });

    expect(row("alice")).toMatchObject({ busy: true, partnerId: "bob" });
    expect(row("bob")).toMatchObject({ busy: true, partnerId: "alice" });

    const res = await send({ fromId: "dave", toId: "bob", type: "request" });
    expect(await res.json()).toEqual({ ok: true, autoDeclined: true });
  });

  it.each([
    ["bob", "carol"],
    ["carol", "bob"],
  ])("a decline from %s to %s, with bob mid-call, frees nobody", async (fromId, toId) => {
    seed("alice");
    seed("bob");
    seed("carol");
    await connect("alice", "bob");

    await send({ fromId, toId, type: "decline" });

    expect(row("alice")).toMatchObject({ busy: true, partnerId: "bob" });
    expect(row("bob")).toMatchObject({ busy: true, partnerId: "alice" });
    expect(row("carol")).toMatchObject({ busy: false, partnerId: null });
  });

  it("a late accept does not steal a user who is already in another chat", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    // alice gave up on bob and is now chatting with carol; bob's accept lands late.
    await connect("alice", "carol");
    await send({ fromId: "bob", toId: "alice", type: "accept" });

    expect(row("alice")).toMatchObject({ busy: true, partnerId: "carol" });

    // alice's client answers the stray accept with end, which frees only bob.
    await send({ fromId: "alice", toId: "bob", type: "end" });

    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
    expect(row("alice")).toMatchObject({ busy: true, partnerId: "carol" });
    expect(row("carol")).toMatchObject({ busy: true, partnerId: "alice" });
  });

  it("an end from someone who is not the partner frees nobody", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    await connect("alice", "bob");

    // carol's request to bob was cancelled, but bob is in a chat with alice.
    await send({ fromId: "carol", toId: "bob", type: "end" });

    expect(row("alice")).toMatchObject({ busy: true, partnerId: "bob" });
    expect(row("bob")).toMatchObject({ busy: true, partnerId: "alice" });
  });
});

describe("POST /api/signal caller identity (#8)", () => {
  beforeEach(() => db.reset());

  // Abuse case 3: the sender is whoever the token belongs to, whatever the body claims.
  it("fromId is set from the caller's token, and a fromId in the body is ignored", async () => {
    seed("alice");
    seed("bob");
    seed("mallory");

    await post({ fromId: "alice", toId: "bob", type: "request" }, authAs("mallory"));

    expect(db.signalRows).toMatchObject([{ fromId: "mallory", toId: "bob", type: "request" }]);
  });

  // Abuse case 6: someone who never joined can't flip anyone's busy flag or write a signal.
  it.each([
    ["no token", {}],
    ["an unknown token", authAs("mallory")],
    ["a public handle as the token", { authorization: "Bearer alice" }],
  ])("a signal with %s is refused and changes nothing", async (_, headers) => {
    seed("alice");
    seed("bob");
    Object.assign(db.presenceRows[0], { busy: true, partnerId: "bob" });
    Object.assign(db.presenceRows[1], { busy: true, partnerId: "alice" });

    const res = await post({ fromId: "alice", toId: "bob", type: "decline" }, headers);

    expect(res.status).toBe(401);
    expect(db.presenceRows).toMatchObject([
      { id: "alice", busy: true, partnerId: "bob" },
      { id: "bob", busy: true, partnerId: "alice" },
    ]);
    expect(db.signalRows).toEqual([]);
  });

  it.each([["", "empty"], ["x".repeat(65), "too long"]])("rejects a toId that is %s (%s)", async (toId) => {
    seed("alice");
    const res = await send({ fromId: "alice", toId, type: "request" });
    expect(res.status).toBe(400);
  });

  it("rejects a signal to yourself", async () => {
    seed("alice");
    const res = await send({ fromId: "alice", toId: "alice", type: "request" });
    expect(res.status).toBe(400);
    expect(db.signalRows).toEqual([]);
  });
});
