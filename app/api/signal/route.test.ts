import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { FakePrisma } from "@/lib/testing/fake-prisma";
import { REQUEST_TTL_MS } from "@/lib/presence";
import { MAILBOX_LIMITS, RATE_LIMITS } from "@/lib/rate-limit";
import { authAs, tokenHashFor } from "@/lib/testing/tokens";
import { OFFLINE_REASON } from "@/lib/types";
import { POST } from "./route";

vi.mock("@/lib/prisma", async () => {
  const { createFakePrisma } = await import("@/lib/testing/fake-prisma");
  return { prisma: createFakePrisma() };
});

const db = prisma as unknown as FakePrisma;

function seed(id: string, busy = false) {
  db.presenceRows.push({ id, tokenHash: tokenHashFor(id), lat: 51.5, lng: -0.1, busy, partnerId: null, pendingTo: null, pendingSince: null, lastSeen: new Date() });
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
      { fromId: "bob", toId: "alice", type: "decline", payload: OFFLINE_REASON },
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
    await send({ fromId: "alice", toId: "bob", type: "request" });
    await send({ fromId: "alice", toId: "bob", type: "end" });
    await connect("alice", "carol");
    const res = await send({ fromId: "bob", toId: "alice", type: "accept" });

    // alice has no request out to bob any more, so the accept is refused outright (#8).
    expect(res.status).toBe(403);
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

// Signals are only accepted between users with a pending request or an active chat (#8).
describe("POST /api/signal connection gate (#8)", () => {
  beforeEach(() => db.reset());

  const row = (id: string) => db.presenceRows.find((r) => r.id === id);
  const pair = (a: string, b: string) => {
    Object.assign(row(a)!, { busy: true, partnerId: b });
    Object.assign(row(b)!, { busy: true, partnerId: a });
  };

  it("the whole flow works: request, accept, offer/answer/ice both ways, end", async () => {
    seed("alice");
    seed("bob");

    const steps: [string, string, string][] = [
      ["alice", "bob", "request"],
      ["bob", "alice", "accept"],
      ["alice", "bob", "offer"],
      ["bob", "alice", "answer"],
      ["alice", "bob", "ice"],
      ["bob", "alice", "ice"],
      ["bob", "alice", "end"],
    ];
    for (const [fromId, toId, type] of steps) {
      const res = await send({ fromId, toId, type, payload: type === "request" ? undefined : "x" });
      expect([type, res.status]).toEqual([type, 200]);
    }
    expect(db.signalRows.map((s) => s.type)).toEqual(steps.map(([, , t]) => t));
    expect(row("alice")).toMatchObject({ busy: false, partnerId: null, pendingTo: null });
  });

  // #16: the prompt can outlive the requester. Accepting then must not leave anyone busy.
  it("an accept to a requester who has gone is refused and makes nobody busy", async () => {
    seed("alice");
    seed("bob");
    await send({ fromId: "alice", toId: "bob", type: "request" });
    db.presenceRows.splice(db.presenceRows.indexOf(row("alice")!), 1); // alice leaves

    const res = await send({ fromId: "bob", toId: "alice", type: "accept", payload: "answer" });

    expect(res.status).toBe(403);
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
    expect(db.signalRows.filter((s) => s.type === "accept")).toEqual([]);
  });

  it("a request can be declined by its target, and a cancelled one can't be accepted", async () => {
    seed("alice");
    seed("bob");
    seed("carol");

    await send({ fromId: "alice", toId: "bob", type: "request" });
    expect((await send({ fromId: "bob", toId: "alice", type: "decline" })).status).toBe(200);
    expect(row("alice")).toMatchObject({ pendingTo: null });

    // carol cancels (her 30 s timer or the Cancel button), then bob's accept lands.
    await send({ fromId: "carol", toId: "bob", type: "request" });
    expect((await send({ fromId: "carol", toId: "bob", type: "end" })).status).toBe(200);
    expect((await send({ fromId: "bob", toId: "carol", type: "accept" })).status).toBe(403);
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
    expect(row("carol")).toMatchObject({ busy: false, partnerId: null });
  });

  it("a request auto-declined because the target is busy leaves nothing pending", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    pair("bob", "carol");

    await send({ fromId: "alice", toId: "bob", type: "request" });

    expect(row("alice")).toMatchObject({ pendingTo: null });
  });

  // Abuse cases 3 and 6: a joined user who is not in the chat can't end it, flip busy flags or
  // inject WebRTC signaling into it, whatever the body says.
  it.each(["accept", "decline", "end", "offer", "answer", "ice"])(
    "%s from a joined stranger to someone mid-call is refused and changes nothing",
    async (type) => {
      seed("alice");
      seed("bob");
      seed("mallory");
      pair("alice", "bob");

      const res = await send({ fromId: "mallory", toId: "bob", type, payload: "x" });

      expect(res.status).toBe(403);
      expect(row("alice")).toMatchObject({ busy: true, partnerId: "bob" });
      expect(row("bob")).toMatchObject({ busy: true, partnerId: "alice" });
      expect(row("mallory")).toMatchObject({ busy: false, partnerId: null });
      expect(db.signalRows).toEqual([]);
    },
  );

  it("a joined stranger can't pair two idle users by accepting for them", async () => {
    seed("alice");
    seed("bob");
    seed("mallory");

    expect((await send({ fromId: "mallory", toId: "alice", type: "accept" })).status).toBe(403);
    expect(db.presenceRows.every((r) => !r.busy && r.partnerId === null)).toBe(true);
  });

  // #24: the requester's offer and ICE travel with the request, so the target can answer at Accept.
  it("the requester can send offer and ice along its pending request", async () => {
    seed("alice");
    seed("bob");
    await send({ fromId: "alice", toId: "bob", type: "request" });

    expect((await send({ fromId: "alice", toId: "bob", type: "offer", payload: "x" })).status).toBe(200);
    expect((await send({ fromId: "alice", toId: "bob", type: "ice", payload: "x" })).status).toBe(200);
    expect(row("alice")).toMatchObject({ busy: false, partnerId: null, pendingTo: "bob" });
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null, pendingTo: null });
  });

  it("the early flow works: request, offer, ice, accept carrying the answer, ice back", async () => {
    seed("alice");
    seed("bob");

    const steps: [string, string, string, string | undefined][] = [
      ["alice", "bob", "request", undefined],
      ["alice", "bob", "offer", "offer-sdp"],
      ["alice", "bob", "ice", "a-ice"],
      ["bob", "alice", "accept", "answer-sdp"],
      ["bob", "alice", "ice", "b-ice"],
      ["alice", "bob", "ice", "a-ice-2"],
    ];
    for (const [fromId, toId, type, payload] of steps) {
      const res = await send({ fromId, toId, type, payload });
      expect([type, res.status]).toEqual([type, 200]);
    }
    expect(db.signalRows.map((s) => [s.type, s.payload])).toEqual(
      steps.map(([, , t, p]) => [t, p ?? null]),
    );
    expect(row("alice")).toMatchObject({ busy: true, partnerId: "bob", pendingTo: null });
  });

  // D1 (#24): only the requester's own addresses go out before Accept, and only to the person it
  // picked. The target's go out only once it accepted.
  it.each(["offer", "answer", "ice"])(
    "the target of a request can't send %s before accepting it",
    async (type) => {
      seed("alice");
      seed("bob");
      await send({ fromId: "alice", toId: "bob", type: "request" });

      expect((await send({ fromId: "bob", toId: "alice", type, payload: "x" })).status).toBe(403);
      expect(db.signalRows.map((s) => s.type)).toEqual(["request"]);
    },
  );

  it.each(["offer", "ice"])(
    "the requester's early %s goes only to the user it asked, not to anyone else",
    async (type) => {
      seed("alice");
      seed("bob");
      seed("carol");
      await send({ fromId: "alice", toId: "bob", type: "request" });

      expect((await send({ fromId: "alice", toId: "carol", type, payload: "x" })).status).toBe(403);
      expect(db.signalRows.map((s) => s.toId)).toEqual(["bob"]);
    },
  );

  it("the requester can't send an answer along its pending request", async () => {
    seed("alice");
    seed("bob");
    await send({ fromId: "alice", toId: "bob", type: "request" });

    expect((await send({ fromId: "alice", toId: "bob", type: "answer", payload: "x" })).status).toBe(403);
  });

  it.each([
    ["declined", "bob", "alice", "decline"],
    ["cancelled or timed out", "alice", "bob", "end"],
  ])("once a request is %s, the requester's offer and ice are refused", async (_, fromId, toId, type) => {
    seed("alice");
    seed("bob");
    await send({ fromId: "alice", toId: "bob", type: "request" });
    await send({ fromId, toId, type });
    const stored = db.signalRows.length;

    expect((await send({ fromId: "alice", toId: "bob", type: "offer", payload: "x" })).status).toBe(403);
    expect((await send({ fromId: "alice", toId: "bob", type: "ice", payload: "x" })).status).toBe(403);
    expect(db.signalRows.length).toBe(stored);
  });

  it.each(["offer", "ice"])(
    "%s from a joined stranger to someone with a pending request is refused",
    async (type) => {
      seed("alice");
      seed("bob");
      seed("mallory");
      await send({ fromId: "alice", toId: "bob", type: "request" });

      expect((await send({ fromId: "mallory", toId: "bob", type, payload: "x" })).status).toBe(403);
      expect((await send({ fromId: "mallory", toId: "alice", type, payload: "x" })).status).toBe(403);
      expect(db.signalRows.map((s) => s.type)).toEqual(["request"]);
    },
  );

  // Only one side records the pair when a late accept found the requester already in another chat.
  it("a one-sided pairing can end, but can't send WebRTC signaling into the other chat", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    pair("alice", "carol");
    Object.assign(row("bob")!, { busy: true, partnerId: "alice" });

    expect((await send({ fromId: "bob", toId: "alice", type: "offer", payload: "x" })).status).toBe(403);
    expect((await send({ fromId: "alice", toId: "bob", type: "end" })).status).toBe(200);
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
    expect(row("alice")).toMatchObject({ busy: true, partnerId: "carol" });
  });

  // The target answers a request with decline; `end` is only for the requester and for partners.
  it("the target of a request can't end it, only decline it", async () => {
    seed("alice");
    seed("bob");
    await send({ fromId: "alice", toId: "bob", type: "request" });

    expect((await send({ fromId: "bob", toId: "alice", type: "end" })).status).toBe(403);
    expect((await send({ fromId: "bob", toId: "alice", type: "decline" })).status).toBe(200);
  });

  it("accepting someone voids your own earlier request, even if its cancel was lost", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    await send({ fromId: "alice", toId: "bob", type: "request" }); // alice's cancel never arrives
    await send({ fromId: "carol", toId: "alice", type: "request" });
    await send({ fromId: "alice", toId: "carol", type: "accept" });

    expect((await send({ fromId: "bob", toId: "alice", type: "accept" })).status).toBe(403);
    expect(row("alice")).toMatchObject({ busy: true, partnerId: "carol", pendingTo: null });
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
  });

  it("a signal to someone who is gone is refused", async () => {
    seed("alice");
    expect((await send({ fromId: "alice", toId: "bob", type: "end" })).status).toBe(403);
  });
});

describe("POST /api/signal rate limit (#9)", () => {
  const T0 = new Date("2026-11-29T12:00:00Z").getTime();

  beforeEach(() => {
    db.reset();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  const row = (id: string) => db.presenceRows.find((r) => r.id === id);

  it("past the limit a signal gets 429, stores nothing and leaves pendingTo alone", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    for (let i = 0; i < RATE_LIMITS.signal; i++) {
      expect((await send({ fromId: "alice", toId: "bob", type: "request" })).status).toBe(200);
      db.signalRows.length = 0; // bob drains his mailbox, so only the rate limit is in play
    }

    const res = await send({ fromId: "alice", toId: "carol", type: "request" });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "too many requests" });
    expect(db.signalRows).toEqual([]);
    expect(row("alice")!.pendingTo).toBe("bob");
  });

  it("one sender's limit doesn't block another sender", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    for (let i = 0; i <= RATE_LIMITS.signal; i++) {
      await send({ fromId: "alice", toId: "bob", type: "request" });
      db.signalRows.length = 0;
    }

    expect((await send({ fromId: "carol", toId: "bob", type: "request" })).status).toBe(200);
  });
});

// #12: each mailbox trip of a handshake starts with one of these posts.
describe("POST /api/signal round trips (#12)", () => {
  beforeEach(() => db.reset());

  it("offer, answer and ice take 3 database round trips, accept 4", async () => {
    seed("alice");
    seed("bob");
    Object.assign(db.presenceRows.find((r) => r.id === "alice")!, { pendingTo: "bob", pendingSince: new Date() });

    db.rounds = 0;
    expect((await send({ fromId: "bob", toId: "alice", type: "accept" })).status).toBe(200);
    expect(db.rounds).toBe(4);

    for (const [fromId, toId, type] of [
      ["alice", "bob", "offer"],
      ["bob", "alice", "answer"],
      ["alice", "bob", "ice"],
    ]) {
      db.rounds = 0;
      expect((await send({ fromId, toId, type, payload: "x" })).status).toBe(200);
      expect([type, db.rounds]).toEqual([type, 3]);
    }
    expect(db.presenceRows.map((r) => [r.id, r.busy, r.partnerId])).toEqual([
      ["alice", true, "bob"],
      ["bob", true, "alice"],
    ]);
  });

  it("an invalid body still counts against the rate limit, and past the limit 429 wins", async () => {
    seed("alice");
    seed("bob");
    for (let i = 0; i < RATE_LIMITS.signal; i++) {
      expect((await send({ fromId: "alice", toId: "bob", type: "bogus" })).status).toBe(400);
    }

    expect((await send({ fromId: "alice", toId: "bob", type: "bogus" })).status).toBe(429);
    expect((await send({ fromId: "alice", toId: "bob", type: "request" })).status).toBe(429);
    expect(db.signalRows).toEqual([]);
  });
});

describe("POST /api/signal mailbox cap (#9)", () => {
  beforeEach(() => db.reset());

  const row = (id: string) => db.presenceRows.find((r) => r.id === id);
  const pending = (toId: string, fromId?: string) =>
    db.signalRows.filter((s) => s.toId === toId && (fromId === undefined || s.fromId === fromId)).length;

  it("a partner can't queue more than the per-sender cap of signals for one user", async () => {
    seed("alice");
    seed("bob");
    Object.assign(row("alice")!, { busy: true, partnerId: "bob" });
    Object.assign(row("bob")!, { busy: true, partnerId: "alice" });
    const ice = { fromId: "alice", toId: "bob", type: "ice", payload: "x".repeat(64 * 1024) };
    for (let i = 0; i < MAILBOX_LIMITS.perSender; i++) {
      expect((await send(ice)).status).toBe(200);
    }

    const res = await send(ice);

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "mailbox full" });
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(pending("bob")).toBe(MAILBOX_LIMITS.perSender);
  });

  it("one sender filling their share doesn't shut out another sender", async () => {
    seed("alice");
    seed("bob");
    seed("carol");
    for (let i = 0; i < MAILBOX_LIMITS.perSender; i++) {
      await send({ fromId: "alice", toId: "bob", type: "request" });
    }
    expect((await send({ fromId: "alice", toId: "bob", type: "request" })).status).toBe(429);

    expect((await send({ fromId: "carol", toId: "bob", type: "request" })).status).toBe(200);
    expect(pending("bob", "carol")).toBe(1);
  });

  it("a full mailbox refuses every sender until its owner drains it", async () => {
    seed("bob");
    const senders = Array.from({ length: MAILBOX_LIMITS.total / MAILBOX_LIMITS.perSender }, (_, i) => `s${i}`);
    for (const s of senders) {
      seed(s);
      for (let i = 0; i < MAILBOX_LIMITS.perSender; i++) {
        expect((await send({ fromId: s, toId: "bob", type: "request" })).status).toBe(200);
      }
    }
    seed("eve");
    expect(pending("bob")).toBe(MAILBOX_LIMITS.total);

    const full = await send({ fromId: "eve", toId: "bob", type: "request" });
    expect(full.status).toBe(429);
    expect(pending("bob")).toBe(MAILBOX_LIMITS.total);
    expect(row("eve")!.pendingTo).toBeNull();

    db.signalRows.length = 0; // bob's poll drains the mailbox
    expect((await send({ fromId: "eve", toId: "bob", type: "request" })).status).toBe(200);
  });

  // A partner who never drains (kept on the map by re-joining instead of polling) must not be
  // able to stop the other side from hanging up: a refused `end` would leave them busy.
  it("a full mailbox still takes end and decline, so nobody is stuck busy", async () => {
    seed("mallory");
    seed("bob");
    for (let k = 0; k < MAILBOX_LIMITS.total / MAILBOX_LIMITS.perSender; k++) {
      seed(`s${k}`);
      const n = MAILBOX_LIMITS.perSender - (k === 0 ? 1 : 0); // fill to one short of the total
      for (let i = 0; i < n; i++) await send({ fromId: `s${k}`, toId: "mallory", type: "request" });
    }
    await send({ fromId: "mallory", toId: "bob", type: "request" });
    expect((await send({ fromId: "bob", toId: "mallory", type: "accept" })).status).toBe(200);
    expect(pending("mallory")).toBe(MAILBOX_LIMITS.total);

    expect((await send({ fromId: "bob", toId: "mallory", type: "end" })).status).toBe(200);
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
  });

  it("end and decline never store a client payload, so skipping the cap can't flood", async () => {
    seed("alice");
    seed("bob");
    await send({ fromId: "alice", toId: "bob", type: "request" });
    await send({ fromId: "bob", toId: "alice", type: "decline", payload: "x".repeat(64 * 1024) });
    await send({ fromId: "alice", toId: "bob", type: "request" });
    await send({ fromId: "alice", toId: "bob", type: "end", payload: "x".repeat(64 * 1024) });

    const teardown = db.signalRows.filter((s) => s.type === "end" || s.type === "decline");
    expect(teardown).toHaveLength(2);
    expect(teardown.every((s) => s.payload === null)).toBe(true);
  });
});

describe("POST /api/signal request expiry (#26)", () => {
  const T0 = new Date("2026-11-30T12:00:00Z").getTime();

  beforeEach(() => {
    db.reset();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    seed("alice");
    seed("bob");
  });
  afterEach(() => vi.useRealTimers());

  const row = (id: string) => db.presenceRows.find((r) => r.id === id)!;
  // Alice asks Bob at T0; the clock then moves on by `ms`, with no cancel ever arriving.
  const requestThenWait = async (ms: number) => {
    expect((await send({ fromId: "alice", toId: "bob", type: "request" })).status).toBe(200);
    db.signalRows.length = 0; // Bob's client drained the request
    vi.setSystemTime(T0 + ms);
  };

  it("a request records when it was made", async () => {
    await requestThenWait(0);

    expect(row("alice")).toMatchObject({ pendingTo: "bob", pendingSince: new Date(T0) });
  });

  it("past the TTL the requester's offer and ice get 403 and store nothing", async () => {
    await requestThenWait(REQUEST_TTL_MS);

    for (const type of ["offer", "ice"]) {
      const res = await send({ fromId: "alice", toId: "bob", type, payload: "x" });
      expect([type, res.status]).toEqual([type, 403]);
    }
    expect(db.signalRows).toEqual([]);
  });

  it("past the TTL the target's accept gets 403, marks nobody busy and stores nothing", async () => {
    await requestThenWait(REQUEST_TTL_MS);

    const res = await send({ fromId: "bob", toId: "alice", type: "accept", payload: "answer" });

    expect(res.status).toBe(403);
    expect(db.signalRows).toEqual([]);
    expect(row("alice")).toMatchObject({ busy: false, partnerId: null });
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
  });

  it("just under the TTL the early offer and the accept with its answer go through as before", async () => {
    await requestThenWait(REQUEST_TTL_MS - 1);

    expect((await send({ fromId: "alice", toId: "bob", type: "offer", payload: "x" })).status).toBe(200);
    expect((await send({ fromId: "alice", toId: "bob", type: "ice", payload: "x" })).status).toBe(200);
    expect((await send({ fromId: "bob", toId: "alice", type: "accept", payload: "answer" })).status).toBe(200);

    expect(db.signalRows.map((s) => s.type)).toEqual(["offer", "ice", "accept"]);
    expect(row("alice")).toMatchObject({ busy: true, partnerId: "bob", pendingTo: null, pendingSince: null });
    expect(row("bob")).toMatchObject({ busy: true, partnerId: "alice" });
  });

  it("past the TTL the requester's late cancel and the target's decline still get through and clear it", async () => {
    await requestThenWait(REQUEST_TTL_MS);
    expect((await send({ fromId: "alice", toId: "bob", type: "end" })).status).toBe(200);
    expect(row("alice")).toMatchObject({ pendingTo: null, pendingSince: null });

    await requestThenWait(REQUEST_TTL_MS * 2);
    expect((await send({ fromId: "bob", toId: "alice", type: "decline" })).status).toBe(200);
    expect(row("alice")).toMatchObject({ pendingTo: null, pendingSince: null });
  });

  it("a pair accepted in time is freed by end or decline after their request would have expired", async () => {
    await requestThenWait(1_000);
    expect((await send({ fromId: "bob", toId: "alice", type: "accept" })).status).toBe(200);
    vi.setSystemTime(T0 + REQUEST_TTL_MS * 3);

    expect((await send({ fromId: "alice", toId: "bob", type: "offer", payload: "x" })).status).toBe(200);
    expect((await send({ fromId: "bob", toId: "alice", type: "decline" })).status).toBe(200);
    expect(row("alice")).toMatchObject({ busy: false, partnerId: null });
    expect(row("bob")).toMatchObject({ busy: false, partnerId: null });
  });

  it("a request with no time (made before the column existed) counts as lapsed", async () => {
    Object.assign(row("alice"), { pendingTo: "bob", pendingSince: null });

    expect((await send({ fromId: "alice", toId: "bob", type: "offer", payload: "x" })).status).toBe(403);
    expect((await send({ fromId: "bob", toId: "alice", type: "accept" })).status).toBe(403);
    expect((await send({ fromId: "bob", toId: "alice", type: "decline" })).status).toBe(200);
    expect(row("alice")).toMatchObject({ pendingTo: null, busy: false });
    expect(row("bob")).toMatchObject({ busy: false });
  });

  it("asking again after a request expired opens the gate again", async () => {
    await requestThenWait(REQUEST_TTL_MS);
    expect((await send({ fromId: "alice", toId: "bob", type: "request" })).status).toBe(200);

    expect((await send({ fromId: "alice", toId: "bob", type: "offer", payload: "x" })).status).toBe(200);
    expect(row("alice").pendingSince).toEqual(new Date(T0 + REQUEST_TTL_MS));
  });
});
