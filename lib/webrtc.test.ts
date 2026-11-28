import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PeerSession, type DescType } from "./webrtc";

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

  createDataChannel() {
    return { readyState: "connecting", close: () => {} };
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
  const onSignal = vi.fn();
  const session = new PeerSession(initiator, {
    onSignal,
    onChat: vi.fn(),
    onControl: vi.fn(),
    onRemoteStream: vi.fn(),
    onConnectionState: vi.fn(),
    onChannelOpen: vi.fn(),
  });
  return { session, pc: FakePeerConnection.last, onSignal };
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
