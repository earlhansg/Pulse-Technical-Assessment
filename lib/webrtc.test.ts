import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PeerSession,
  decodePeerMessage,
  encodePeerMessage,
  type DescType,
  type PeerControl,
  type PeerMessage,
} from "./webrtc";

// Minimal stand-in for RTCDataChannel: it records what was sent and lets a test deliver frames.
class FakeDataChannel {
  readyState: RTCDataChannelState = "open";
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;

  send(data: string) {
    this.sent.push(data);
  }

  close() {}
}

// Minimal stand-in for RTCPeerConnection. It models only the rule this bug hinges on: a browser
// rejects addIceCandidate() while there is no remote description (InvalidStateError), and the
// description is only in place once setRemoteDescription() has resolved.
class FakePeerConnection {
  static last: FakePeerConnection;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  localDescription: RTCSessionDescriptionInit | null = null;
  signalingState: RTCSignalingState = "stable";
  connectionState: RTCPeerConnectionState = "new";
  added: RTCIceCandidateInit[] = [];
  onicecandidate: unknown = null;
  onnegotiationneeded: unknown = null;
  ontrack: unknown = null;
  onconnectionstatechange: unknown = null;
  ondatachannel: unknown = null;

  constructor() {
    FakePeerConnection.last = this;
  }

  channel: FakeDataChannel | null = null;

  createDataChannel() {
    this.channel = new FakeDataChannel();
    return this.channel;
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    await Promise.resolve();
    this.remoteDescription = desc;
    this.signalingState = desc.type === "offer" ? "have-remote-offer" : "stable";
  }

  async setLocalDescription() {
    await Promise.resolve();
    const type = this.signalingState === "have-remote-offer" ? "answer" : "offer";
    this.localDescription = { type, sdp: `local-${type}` };
    this.signalingState = type === "answer" ? "stable" : "have-local-offer";
  }

  async addIceCandidate(candidate: RTCIceCandidateInit) {
    if (!this.remoteDescription) {
      throw new DOMException("No remote description", "InvalidStateError");
    }
    this.added.push(candidate);
  }

  getSenders() {
    return [];
  }

  close() {}
}

const offer = JSON.stringify({ type: "offer", sdp: "remote-offer" });
const answer = JSON.stringify({ type: "answer", sdp: "remote-answer" });
const ice1: RTCIceCandidateInit = { candidate: "candidate:1", sdpMid: "0" };
const ice2: RTCIceCandidateInit = { candidate: "candidate:2", sdpMid: "0" };

function newSession(initiator: boolean) {
  const cb = {
    onSignal: vi.fn(),
    onChat: vi.fn(),
    onControl: vi.fn(),
    onRemoteStream: vi.fn(),
    onConnectionState: vi.fn(),
    onChannelOpen: vi.fn(),
    onChannelClose: vi.fn(),
  };
  const session = new PeerSession(initiator, cb);
  return { session, pc: FakePeerConnection.last, onSignal: cb.onSignal, cb };
}

// One poll batch, dispatched exactly like app/page.tsx: each signal fire-and-forget, in order.
function deliverBatch(session: PeerSession, batch: [DescType, string][]) {
  for (const [type, payload] of batch) void session.handleSignal(type, payload);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("PeerSession ICE candidate queue", () => {
  beforeEach(() => {
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answerer adds ICE that arrived in the same batch as the offer", async () => {
    const { session, pc, onSignal } = newSession(false);
    // The answer must go out only after the queue is flushed, so record what was added by then.
    let addedWhenAnswered: RTCIceCandidateInit[] = [];
    onSignal.mockImplementation((type: DescType) => {
      if (type === "answer") addedWhenAnswered = [...pc.added];
    });

    deliverBatch(session, [
      ["offer", offer],
      ["ice", JSON.stringify(ice1)],
      ["ice", JSON.stringify(ice2)],
    ]);
    await settle();

    expect(pc.added).toEqual([ice1, ice2]);
    expect(onSignal).toHaveBeenCalledWith("answer", expect.any(String));
    expect(addedWhenAnswered).toEqual([ice1, ice2]);
  });

  it("initiator adds ICE that arrived in the same batch as the answer", async () => {
    const { session, pc } = newSession(true);
    pc.signalingState = "have-local-offer";

    deliverBatch(session, [
      ["answer", answer],
      ["ice", JSON.stringify(ice1)],
      ["ice", JSON.stringify(ice2)],
    ]);
    await settle();

    expect(pc.added).toEqual([ice1, ice2]);
  });

  it("ICE arriving once a remote description exists is added directly, not queued", async () => {
    const { session, pc } = newSession(false);
    deliverBatch(session, [["offer", offer]]);
    await settle();

    deliverBatch(session, [["ice", JSON.stringify(ice1)]]);
    await settle();

    expect(pc.added).toEqual([ice1]);
  });
});

// #24: the accepter answers the offer that came with the request, and the answer rides in its
// accept, so answerOffer hands the answer back instead of sending it.
describe("PeerSession answerOffer", () => {
  beforeEach(() => {
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the answer without sending it, after the ICE held with the offer is added", async () => {
    const { session, pc, onSignal } = newSession(false);
    deliverBatch(session, [["ice", JSON.stringify(ice1)]]);

    const result = await session.answerOffer(offer);

    expect(JSON.parse(result!)).toEqual({ type: "answer", sdp: "local-answer" });
    expect(pc.added).toEqual([ice1]);
    expect(onSignal).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "{"],
    ["not an offer", answer],
  ])("a payload that is %s gives null and sets nothing", async (_, payload) => {
    const { session, pc } = newSession(false);

    expect(await session.answerOffer(payload)).toBeNull();
    expect(pc.remoteDescription).toBeNull();
  });

  it("a closed session gives null", async () => {
    const { session, pc } = newSession(false);
    session.close();

    expect(await session.answerOffer(offer)).toBeNull();
    expect(pc.remoteDescription).toBeNull();
  });
});

// Two sessions joined by fake channels: A is the initiator (it creates the channel), B receives
// its end through ondatachannel, as in a real call.
function connectedPair() {
  const a = newSession(true);
  const aChannel = a.pc.channel!;
  const b = newSession(false);
  const bChannel = new FakeDataChannel();
  (b.pc.ondatachannel as (e: { channel: FakeDataChannel }) => void)({ channel: bChannel });
  return { a, b, aChannel, bChannel };
}

// Carry every frame one side sent to the other side, as the real channel would.
function carry(from: FakeDataChannel, to: FakeDataChannel) {
  for (const data of from.sent.splice(0)) to.onmessage?.({ data });
}

const controls: PeerControl[] = ["video-request", "video-accept", "video-decline", "video-end"];

// Frames a stranger could send that are not a known message shape.
const junk: [string, unknown][] = [
  ["non-JSON text", "{"],
  ["non-string data", new ArrayBuffer(4)],
  ["JSON null", "null"],
  ["a JSON array", '["chat","x"]'],
  ["the old 'msg' tag", '{"t":"msg","text":"x"}'],
  ["chat without text", '{"t":"chat"}'],
  ["chat with non-string text", '{"t":"chat","text":42}'],
  ["an unknown control", '{"t":"ctrl","ctrl":"self-destruct"}'],
  ["a non-string control", '{"t":"ctrl","ctrl":1}'],
  ["an unknown tag", '{"t":"file","name":"x"}'],
];

describe("PeerSession data channel messages", () => {
  beforeEach(() => {
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("chat sent by one peer reaches the other peer's onChat, both ways", () => {
    const { a, b, aChannel, bChannel } = connectedPair();

    a.session.sendChat("hello from A");
    carry(aChannel, bChannel);
    b.session.sendChat("héllo 👋 from B");
    carry(bChannel, aChannel);

    expect(b.cb.onChat).toHaveBeenCalledTimes(1);
    expect(b.cb.onChat).toHaveBeenCalledWith("hello from A");
    expect(a.cb.onChat).toHaveBeenCalledTimes(1);
    expect(a.cb.onChat).toHaveBeenCalledWith("héllo 👋 from B");
    expect(a.cb.onControl).not.toHaveBeenCalled();
    expect(b.cb.onControl).not.toHaveBeenCalled();
  });

  it("every video control round-trips to the other peer's onControl", () => {
    const { a, b, aChannel, bChannel } = connectedPair();

    for (const ctrl of controls) a.session.sendControl(ctrl);
    carry(aChannel, bChannel);

    expect(b.cb.onControl.mock.calls).toEqual(controls.map((ctrl) => [ctrl]));
    expect(b.cb.onChat).not.toHaveBeenCalled();
  });

  it.each(junk)("decodePeerMessage rejects %s", (_label, raw) => {
    expect(decodePeerMessage(raw)).toBeNull();
  });

  it("frames that are not a known shape never reach onChat or onControl", () => {
    const { b, bChannel } = connectedPair();

    for (const [, data] of junk) bChannel.onmessage?.({ data });

    expect(b.cb.onChat).not.toHaveBeenCalled();
    expect(b.cb.onControl).not.toHaveBeenCalled();
  });

  it("encodePeerMessage output decodes back to the same message", () => {
    const messages: PeerMessage[] = [
      { t: "chat", text: "héllo 👋, \"quoted\" and \ escaped" },
      ...controls.map((ctrl): PeerMessage => ({ t: "ctrl", ctrl })),
    ];

    for (const msg of messages) {
      expect(decodePeerMessage(encodePeerMessage(msg))).toEqual(msg);
    }
  });
});

// #5: a stranger closing their tab closes the data channel within a second, but ICE only reports
// `failed` ~16 s later. The channel close is the fast signal; the connection state tells a hang-up
// (still connected) from a network failure (already disconnected or failed).
describe("PeerSession data channel close", () => {
  beforeEach(() => {
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("the remote closing the channel while connected reports a hang-up, on both roles", () => {
    const { a, b, aChannel, bChannel } = connectedPair();
    a.pc.connectionState = "connected";
    b.pc.connectionState = "connected";

    bChannel.onclose?.();
    aChannel.onclose?.();

    expect(b.cb.onChannelClose.mock.calls).toEqual([[true]]);
    expect(a.cb.onChannelClose.mock.calls).toEqual([[true]]);
  });

  it.each(["disconnected", "failed"] as RTCPeerConnectionState[])(
    "a channel closing once the connection is %s reports a network failure",
    (state) => {
      const { b, bChannel } = connectedPair();
      b.pc.connectionState = state;

      bChannel.onclose?.();

      expect(b.cb.onChannelClose.mock.calls).toEqual([[false]]);
    },
  );

  // ICE failing with no channel close (e.g. the network dropped) must still reach the page,
  // which shows the network message for it.
  it("an ICE failure is forwarded as the connection state", () => {
    const { b } = connectedPair();
    b.pc.connectionState = "failed";

    (b.pc.onconnectionstatechange as () => void)();

    expect(b.cb.onConnectionState).toHaveBeenCalledWith("failed");
    expect(b.cb.onChannelClose).not.toHaveBeenCalled();
  });

  it("our own close() does not report the channel closing", () => {
    const { b, bChannel } = connectedPair();
    b.pc.connectionState = "connected";

    b.session.close();
    bChannel.onclose?.(); // a real channel fires close after dc.close()

    expect(b.cb.onChannelClose).not.toHaveBeenCalled();
  });
});
