export type DescType = "offer" | "answer" | "ice";
// One list drives both the PeerControl type and the receive-side allow-list.
export const PEER_CONTROLS = [
  "video-request",
  "video-accept",
  "video-decline",
  "video-end",
] as const;
export type PeerControl = (typeof PEER_CONTROLS)[number];

// The data-channel wire format, defined once. Every send goes through encodePeerMessage and the
// single receive handler through decodePeerMessage, so the two sides can't drift apart again
// (#2: sendChat tagged frames "msg" while the receiver only accepted "chat").
export type PeerMessage =
  | { t: "chat"; text: string }
  | { t: "ctrl"; ctrl: PeerControl };

export function encodePeerMessage(msg: PeerMessage): string {
  return JSON.stringify(msg);
}

// Frames come from an anonymous stranger, so anything that is not exactly a known shape is
// rejected here (null) instead of reaching the UI. Rejected frames are not logged: they may hold
// chat text, and chat content must never leave the two browsers.
export function decodePeerMessage(raw: unknown): PeerMessage | null {
  if (typeof raw !== "string") return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null) return null;
  const { t, text, ctrl } = msg as Record<string, unknown>;
  if (t === "chat" && typeof text === "string") return { t, text };
  if (t === "ctrl" && PEER_CONTROLS.includes(ctrl as PeerControl)) {
    return { t, ctrl: ctrl as PeerControl };
  }
  return null;
}

interface PeerCallbacks {
  onSignal: (type: DescType, payload: string) => void;
  onChat: (text: string) => void;
  onControl: (ctrl: PeerControl) => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onConnectionState: (state: RTCPeerConnectionState) => void;
  onChannelOpen: () => void;
  // The data channel closed without us closing the session. `peerHungUp` is true when the
  // connection was still up, i.e. the stranger closed it (hung up, closed the tab).
  onChannelClose: (peerHungUp: boolean) => void;
}

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

export class PeerSession {
  private pc: RTCPeerConnection;
  private dc: RTCDataChannel | null = null;
  private readonly polite: boolean;
  private makingOffer = false;
  private ignoreOffer = false;
  private localStream: MediaStream | null = null;
  private closed = false;
  private readonly cb: PeerCallbacks;
  private pendingCandidates: RTCIceCandidateInit[] = [];

  constructor(initiator: boolean, cb: PeerCallbacks) {
    this.cb = cb;
    this.polite = !initiator;
    this.pc = new RTCPeerConnection(ICE_CONFIG);

    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        this.cb.onSignal("ice", JSON.stringify(candidate));
      }
    };

    this.pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        await this.pc.setLocalDescription();
        if (this.pc.localDescription) {
          this.cb.onSignal("offer", JSON.stringify(this.pc.localDescription));
        }
      } finally {
        this.makingOffer = false;
      }
    };

    this.pc.ontrack = ({ streams }) => {
      this.cb.onRemoteStream(streams[0] ?? null);
    };

    this.pc.onconnectionstatechange = () => {
      this.cb.onConnectionState(this.pc.connectionState);
    };

    if (initiator) {
      this.dc = this.pc.createDataChannel("chat");
      this.wireDataChannel(this.dc);
    } else {
      this.pc.ondatachannel = (e) => {
        this.dc = e.channel;
        this.wireDataChannel(this.dc);
      };
    }
  }

  private wireDataChannel(dc: RTCDataChannel) {
    dc.onopen = () => this.cb.onChannelOpen();
    // The stranger closing their side closes ours within a second, while ICE takes ~16 s to report
    // `failed` (#5). A channel can also close because the network went away, so the connection
    // state tells the two apart: a peer that hung up leaves it `connected`. Our own close() also
    // fires this, and is ignored.
    dc.onclose = () => {
      if (this.closed) return;
      this.cb.onChannelClose(this.pc.connectionState === "connected");
    };
    dc.onmessage = (e) => {
      const msg = decodePeerMessage(e.data);
      if (!msg) return;
      if (msg.t === "chat") this.cb.onChat(msg.text);
      else this.cb.onControl(msg.ctrl);
    };
  }

  async handleSignal(type: DescType, payload: string) {
    if (this.closed) return;
    const data = JSON.parse(payload);

    if (type === "ice") {
      if (!this.pc.remoteDescription) {
        this.pendingCandidates.push(data);
        return;
      }
      try {
        await this.pc.addIceCandidate(data);
      } catch {}
      return;
    }

    const desc = data as RTCSessionDescriptionInit;
    const offerCollision =
      desc.type === "offer" &&
      (this.makingOffer || this.pc.signalingState !== "stable");
    this.ignoreOffer = !this.polite && offerCollision;
    if (this.ignoreOffer) return;

    if (desc.type === "offer") {
      const answer = await this.applyOffer(desc);
      if (answer) this.cb.onSignal("answer", answer);
      return;
    }
    await this.setRemote(desc);
  }

  // Answers an offer and hands the answer back instead of sending it: the accepter answers the
  // offer that came with the request, and its answer rides in its accept (#24). The payload comes
  // from the stranger, so anything that isn't a usable offer gives null.
  async answerOffer(payload: string): Promise<string | null> {
    if (this.closed) return null;
    try {
      const desc = JSON.parse(payload) as RTCSessionDescriptionInit | null;
      if (desc?.type !== "offer") return null;
      return await this.applyOffer(desc);
    } catch {
      return null;
    }
  }

  private async applyOffer(desc: RTCSessionDescriptionInit): Promise<string | null> {
    await this.setRemote(desc);
    await this.pc.setLocalDescription();
    return this.pc.localDescription ? JSON.stringify(this.pc.localDescription) : null;
  }

  private async setRemote(desc: RTCSessionDescriptionInit) {
    await this.pc.setRemoteDescription(desc);
    // Flush only now: a poll batch delivers the description and its ICE candidates together, and
    // the candidates queue up while this call is awaiting. addIceCandidate() is rejected until a
    // remote description exists, so flushing any earlier would drop them and ICE would never start.
    await this.flushPendingCandidates();
  }

  private async flushPendingCandidates() {
    if (this.pendingCandidates.length === 0) return;
    const queued = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {}
    }
  }

  sendChat(text: string) {
    this.safeSend({ t: "chat", text });
  }

  sendControl(ctrl: PeerControl) {
    this.safeSend({ t: "ctrl", ctrl });
  }

  private safeSend(msg: PeerMessage) {
    if (this.dc && this.dc.readyState === "open") {
      this.dc.send(encodePeerMessage(msg));
    }
  }

  async startVideo(): Promise<MediaStream> {
    if (!this.localStream) {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      for (const track of this.localStream.getTracks()) {
        this.pc.addTrack(track, this.localStream);
      }
    }
    return this.localStream;
  }

  stopVideo() {
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) track.stop();
      for (const sender of this.pc.getSenders()) {
        if (sender.track) {
          try {
            this.pc.removeTrack(sender);
          } catch {}
        }
      }
      this.localStream = null;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.stopVideo();
    if (this.dc) {
      try {
        this.dc.close();
      } catch {}
    }
    try {
      this.pc.close();
    } catch {}
  }
}
