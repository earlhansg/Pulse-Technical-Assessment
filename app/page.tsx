"use client";

import { useEffect, useRef, useState } from "react";
import EntryGate from "./components/EntryGate";
import WorldMap from "./components/WorldMap";
import ConnectionPrompt from "./components/ConnectionPrompt";
import ChatPanel, { type ChatMessage } from "./components/ChatPanel";
import VideoPanel from "./components/VideoPanel";
import StatusLayer from "./components/StatusLayer";
import MapChrome from "./components/MapChrome";
import { join, leave, poll, sendSignal } from "@/lib/api";
import { PeerSession, type DescType, type PeerControl } from "@/lib/webrtc";
import { REQUEST_TIMEOUT_MS, nextPollDelay, shouldRejoin } from "@/lib/presence";
import { EarlySignals, PARTNER_LEFT, endOutcome } from "@/lib/handshake";
import { createPollLoop } from "@/lib/poll-loop";
import {
  createNoticeQueue,
  type Notice,
  type NoticeQueue,
  type NoticeType,
} from "@/lib/notice-queue";
import {
  OFFLINE_REASON,
  type PeerDot,
  type SignalMsg,
  type SignalType,
} from "@/lib/types";

// Notice copy shared by more than one path. One voice for every status message (#30): plain,
// "they" for the stranger, what happened and, where useful, what to do next.
const LOST = "Connection lost. Check your network and try again.";
const NO_CAMERA = "Couldn't start your camera. Check its permission.";

type Conn =
  | { kind: "idle" }
  | { kind: "requesting"; peerId: string; startedAt: number } // startedAt: for the countdown
  | { kind: "incoming"; peerId: string }
  | { kind: "connecting"; peerId: string }
  | { kind: "connected"; peerId: string };

type VideoState = "none" | "requesting" | "incoming" | "active";

export default function Home() {
  const [phase, setPhase] = useState<"gate" | "live">("gate");
  // The session secret /api/join issued (#8). In memory only, so each tab is its
  // own anonymous user and a reload starts a new one. A ref, not state: it is
  // read at send time and replaced by a re-join without a re-render.
  const tokenRef = useRef<string | null>(null);
  const [peers, setPeers] = useState<PeerDot[]>([]);
  // The first request this session dismisses the map's "Tap a dot" hint (#35). State only, so a
  // reload shows it again and nothing is stored.
  const [tapped, setTapped] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [myLocation, setMyLocation] = useState<{ lat: number; lng: number } | null>(
    null,
  );

  const [conn, _setConn] = useState<Conn>({ kind: "idle" });
  const connRef = useRef<Conn>(conn);
  const setConn = (c: Conn) => {
    connRef.current = c;
    _setConn(c);
  };

  const [video, _setVideo] = useState<VideoState>("none");
  const videoRef = useRef<VideoState>(video);
  const setVideo = (v: VideoState) => {
    videoRef.current = v;
    _setVideo(v);
  };

  const peerRef = useRef<PeerSession | null>(null);
  const msgId = useRef(0);
  const requestTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The offer and ICE that came with an incoming request, held until we accept (#24).
  const [early] = useState(() => new EarlySignals());
  // Polls now instead of waiting out the timer. Set by the poll loop while it runs.
  const pollNowRef = useRef<() => void>(() => {});

  // Resolves false if the server refused it, or before the first join succeeded.
  function signal(toId: string, type: SignalType, payload?: string) {
    const token = tokenRef.current;
    return token ? sendSignal(token, toId, type, payload) : Promise.resolve(false);
  }

  // Queued, so each notice is shown for its full time (#30). Created in an effect so it is
  // disposed on unmount, with its timer.
  const notices = useRef<NoticeQueue | null>(null);
  useEffect(() => {
    const queue = createNoticeQueue(setNotice);
    notices.current = queue;
    return () => queue.dispose();
  }, []);

  function showNotice(text: string, type: NoticeType = "info") {
    notices.current?.push(text, type);
  }

  function addMessage(mine: boolean, text: string) {
    setMessages((prev) => [...prev, { id: msgId.current++, mine, text }]);
  }

  function teardown(message?: string, type?: NoticeType) {
    if (requestTimer.current) clearTimeout(requestTimer.current);
    peerRef.current?.close();
    peerRef.current = null;
    early.expect(null);
    setLocalStream(null);
    setRemoteStream(null);
    setVideo("none");
    setMessages([]);
    setConn({ kind: "idle" });
    if (message) showNotice(message, type);
  }

  // `ready` resolves once the server will take our WebRTC signaling to this peer: our request
  // landed (requester), or our accept did (accepter). Until then what the session produces waits,
  // and none of it is sent if that failed or the session was closed meanwhile (#24).
  function startPeer(peerId: string, initiator: boolean, ready: Promise<boolean>) {
    // The connection dropped on its own (the stranger hung up, or the network failed). Send `end`
    // anyway: it frees both users on the server if the stranger's leave never arrived, and the
    // server refuses it for a pair that is already free. A late callback from an old session is
    // ignored.
    const drop = (message: string, type: NoticeType) => {
      if (peerRef.current !== ps) return;
      void signal(peerId, "end");
      teardown(message, type);
    };
    const ps: PeerSession = new PeerSession(initiator, {
      onSignal: (type: DescType, payload: string) => {
        void ready.then((ok) => {
          if (ok && peerRef.current === ps) void signal(peerId, type, payload);
        });
      },
      onChat: (text) => addMessage(false, text),
      onControl: (ctrl) => handleControl(ctrl),
      onRemoteStream: (stream) => setRemoteStream(stream),
      onConnectionState: (state) => {
        if (state === "failed") drop(LOST, "warning");
      },
      onChannelOpen: () => {
        setConn({ kind: "connected", peerId });
      },
      onChannelClose: (peerHungUp) => {
        if (peerHungUp) drop(PARTNER_LEFT, "info");
        else drop(LOST, "warning");
      },
    });
    peerRef.current = ps;
    return ps;
  }

  function handleControl(ctrl: PeerControl) {
    const ps = peerRef.current;
    switch (ctrl) {
      case "video-request":
        if (videoRef.current === "none") setVideo("incoming");
        break;
      case "video-accept":
        if (videoRef.current === "requesting" && ps) {
          ps.startVideo()
            .then((stream) => {
              setLocalStream(stream);
              setVideo("active");
            })
            .catch(() => {
              setVideo("none");
              ps.sendControl("video-end");
              showNotice(NO_CAMERA, "warning");
            });
        }
        break;
      case "video-decline":
        if (videoRef.current === "requesting") {
          setVideo("none");
          showNotice("They declined video. You can keep chatting.");
        }
        break;
      case "video-end":
        ps?.stopVideo();
        setLocalStream(null);
        setRemoteStream(null);
        setVideo("none");
        break;
    }
  }

  function requestConnection(peerId: string) {
    if (connRef.current.kind !== "idle") return;
    setConn({ kind: "requesting", peerId, startedAt: Date.now() });
    // Our offer and ICE go out with the request (#24), so the target can answer the moment it
    // accepts. They wait for the request to land, as the server allows them only along it.
    const sent = signal(peerId, "request");
    startPeer(peerId, true, sent);
    // Refused when our session is gone (reaped, re-join pending): don't sit on
    // "Requesting…" for the full timeout.
    void sent.then((ok) => {
      const c = connRef.current;
      if (!ok && c.kind === "requesting" && c.peerId === peerId) {
        teardown("Couldn't send the request. Try again in a moment.", "warning");
      }
    });
    requestTimer.current = setTimeout(() => {
      if (
        connRef.current.kind === "requesting" &&
        connRef.current.peerId === peerId
      ) {
        void signal(peerId, "end");
        teardown(`No answer after ${REQUEST_TIMEOUT_MS / 1000} seconds. Try someone else.`);
      }
    }, REQUEST_TIMEOUT_MS);
  }

  function cancelRequest() {
    if (connRef.current.kind === "requesting") {
      void signal(connRef.current.peerId, "end");
    }
    teardown();
  }

  async function acceptIncoming() {
    if (connRef.current.kind !== "incoming") return;
    const peerId = connRef.current.peerId;
    const { offer, ice } = early.take(peerId);
    // Our answer and ICE (our addresses) go out only now. The answer rides in the accept itself,
    // so the requester can connect from one poll (#24). Our ICE waits for the accept to land, as
    // the server allows it only between partners.
    let accepted: (ok: boolean) => void = () => {};
    const ready = new Promise<boolean>((resolve) => (accepted = resolve));
    const ps = startPeer(peerId, false, ready);
    setConn({ kind: "connecting", peerId });
    // Don't wait out the 1.5 s idle timer: without an offer yet, it is in our mailbox.
    pollNowRef.current();
    for (const candidate of ice) void ps.handleSignal("ice", candidate);
    // Without an offer (we accepted before it reached us), a plain accept: the offer arrives on
    // its own, and its answer goes out like any other signal.
    const answer = offer ? await ps.answerOffer(offer) : null;
    if (peerRef.current !== ps) {
      // We hung up while answering, before the accept went out: decline, or they'd wait it out.
      accepted(false);
      void signal(peerId, "decline");
      return;
    }
    // The server refuses an accept once the requester stopped waiting (cancel
    // or timeout, #8). Their `end` usually gets here first; if not, don't sit
    // on "Connecting…".
    void signal(peerId, "accept", answer ?? undefined).then((ok) => {
      accepted(ok);
      const c = connRef.current;
      if (!ok && c.kind === "connecting" && c.peerId === peerId) {
        teardown("They're no longer waiting.");
      }
    });
  }

  function declineIncoming() {
    if (connRef.current.kind !== "incoming") return;
    void signal(connRef.current.peerId, "decline");
    early.expect(null);
    setConn({ kind: "idle" });
  }

  function endConnection() {
    const c = connRef.current;
    if (c.kind === "connecting" || c.kind === "connected") {
      void signal(c.peerId, "end");
    }
    teardown();
  }

  function startVideoRequest() {
    if (videoRef.current !== "none" || !peerRef.current) return;
    setVideo("requesting");
    peerRef.current.sendControl("video-request");
  }

  function acceptVideo() {
    const ps = peerRef.current;
    if (!ps) return;
    ps.startVideo()
      .then((stream) => {
        setLocalStream(stream);
        ps.sendControl("video-accept");
        setVideo("active");
      })
      .catch(() => {
        ps.sendControl("video-decline");
        setVideo("none");
        showNotice(NO_CAMERA, "warning");
      });
  }

  function declineVideo() {
    peerRef.current?.sendControl("video-decline");
    setVideo("none");
  }

  function endVideo() {
    const ps = peerRef.current;
    ps?.stopVideo();
    ps?.sendControl("video-end");
    setLocalStream(null);
    setRemoteStream(null);
    setVideo("none");
  }

  function processSignal(sig: SignalMsg) {
    switch (sig.type) {
      case "request": {
        if (connRef.current.kind === "idle") {
          setConn({ kind: "incoming", peerId: sig.fromId });
          early.expect(sig.fromId);
        } else {
          void signal(sig.fromId, "decline");
        }
        break;
      }
      case "accept": {
        const c = connRef.current;
        if (c.kind === "requesting" && c.peerId === sig.fromId) {
          if (requestTimer.current) clearTimeout(requestTimer.current);
          setConn({ kind: "connecting", peerId: sig.fromId });
          // Our session started with the request, so they had our offer. Their answer rides in
          // the accept, unless they accepted before the offer reached them: then it comes on its
          // own (#24). The payload is the stranger's, so a bad one is ignored.
          if (sig.payload) {
            void peerRef.current?.handleSignal("answer", sig.payload).catch(() => {});
          }
        } else {
          // We stopped waiting (timed out or cancelled) while this accept was
          // in flight, so the server now holds us both busy as partners. End it
          // so both are freed and the accepter isn't left on "Connecting…".
          void signal(sig.fromId, "end");
        }
        break;
      }
      case "decline": {
        const c = connRef.current;
        if (c.kind === "requesting" && c.peerId === sig.fromId) {
          if (requestTimer.current) clearTimeout(requestTimer.current);
          teardown(
            sig.payload === OFFLINE_REASON
              ? "They went offline."
              : "They declined. Try someone else.",
          );
        }
        break;
      }
      case "offer":
      case "answer":
      case "ice": {
        const c = connRef.current;
        // Sent with a request we haven't answered yet (#24): held until we accept. Anything
        // from anyone else is dropped there.
        if (c.kind === "incoming") {
          early.hold(sig.fromId, sig.type, sig.payload);
          break;
        }
        const peerId =
          c.kind === "connecting" || c.kind === "connected" ? c.peerId : null;
        if (peerRef.current && peerId === sig.fromId) {
          void peerRef.current.handleSignal(
            sig.type as DescType,
            sig.payload ?? "",
          );
        }
        break;
      }
      case "end": {
        const c = connRef.current;
        const peerId = c.kind === "idle" ? null : c.peerId;
        const outcome = endOutcome(c.kind, peerId, sig.fromId, sig.payload);
        if (outcome.action === "close") {
          early.expect(null);
          setConn({ kind: "idle" });
          if (outcome.notice) showNotice(outcome.notice);
        } else if (outcome.action === "teardown") teardown(outcome.notice);
        break;
      }
    }
  }

  const processSignalRef = useRef(processSignal);
  useEffect(() => {
    processSignalRef.current = processSignal;
  });

  // The server reaps a row after STALE_MS without a poll, which also hits a
  // live tab that was paused (background throttling, sleep, network drop).
  // Re-join with the same offset dot the server gave us, so a re-join (even one
  // forced by someone else's leave call) never reveals a new offset sample.
  const myDot = useRef<{ lat: number; lng: number } | null>(null);
  const lastRejoinAt = useRef<number | null>(null);
  async function rejoinIfReaped(present: boolean) {
    const now = Date.now();
    if (!shouldRejoin(present, lastRejoinAt.current, now)) return;
    // Without a confirmed dot (the first join failed) this is a first join.
    const dot = myDot.current;
    const coords = dot ?? myLocation;
    if (!coords) return;
    lastRejoinAt.current = now;
    const stored = await join(tokenRef.current, coords.lat, coords.lng, dot !== null);
    if (!stored) return;
    tokenRef.current = stored.token;
    myDot.current = { lat: stored.lat, lng: stored.lng };
    showNotice("You're back on the map after a brief disconnect.", "success");
  }

  const rejoinIfReapedRef = useRef(rejoinIfReaped);
  useEffect(() => {
    rejoinIfReapedRef.current = rejoinIfReaped;
  });

  useEffect(() => {
    if (phase !== "live") return;
    let active = true;
    const loop = createPollLoop(
      async () => {
        // No token (the first join failed) or a session the server no longer
        // knows (null): keep the last peers on screen and re-join.
        const token = tokenRef.current;
        const data = token ? await poll(token) : null;
        if (!active) return;
        if (data) {
          setPeers(data.peers);
          for (const s of data.signals) processSignalRef.current(s);
        }
        await rejoinIfReapedRef.current(data?.present ?? false);
      },
      // Fast only while waiting on the other side's next step of a connection
      // (#12); idle, incoming and connected clients keep the normal cadence.
      (elapsedMs) => {
        const kind = connRef.current.kind;
        return nextPollDelay(kind === "requesting" || kind === "connecting", elapsedMs);
      },
    );
    pollNowRef.current = loop.kick;
    loop.start();

    return () => {
      active = false;
      loop.stop();
      pollNowRef.current = () => {};
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "live") return;
    // Close the peer first, so the stranger's data channel closes now and they see
    // "They left the chat." at once, without waiting for the leave's `end` (#5).
    const onLeave = () => {
      peerRef.current?.close();
      if (tokenRef.current) leave(tokenRef.current);
    };
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("beforeunload", onLeave);
    };
  }, [phase]);

  async function handleReady(lat: number, lng: number) {
    setMyLocation({ lat, lng });
    const stored = await join(null, lat, lng);
    if (stored) {
      tokenRef.current = stored.token;
      myDot.current = { lat: stored.lat, lng: stored.lng };
    }
    setPhase("live");
  }

  if (phase === "gate") {
    return <EntryGate onReady={handleReady} />;
  }

  const inChat = conn.kind === "connecting" || conn.kind === "connected";

  return (
    <main className="fixed inset-0 overflow-hidden">
      <WorldMap
        peers={peers}
        me={myLocation}
        onPeerClick={(id) => {
          setTapped(true);
          requestConnection(id);
        }}
        canConnect={conn.kind === "idle"}
      />

      <MapChrome others={peers.length} idle={conn.kind === "idle"} tapped={tapped} />

      <StatusLayer
        notice={notice}
        request={conn.kind === "requesting" ? { startedAt: conn.startedAt } : null}
        videoWaiting={video === "requesting"}
        onCancel={cancelRequest}
      />

      {conn.kind === "incoming" && (
        <ConnectionPrompt
          title="A stranger wants to connect"
          acceptLabel="Accept"
          declineLabel="Decline"
          onAccept={() => void acceptIncoming()}
          onDecline={declineIncoming}
        />
      )}

      {inChat && (
        <ChatPanel
          peerId={conn.peerId}
          messages={messages}
          connected={conn.kind === "connected"}
          videoBusy={video !== "none"}
          onSend={(text) => {
            peerRef.current?.sendChat(text);
            addMessage(true, text);
          }}
          onStartVideo={startVideoRequest}
          onEnd={endConnection}
        />
      )}

      {video === "incoming" && (
        <ConnectionPrompt
          title="Start video call?"
          subtitle="The stranger wants to turn on video."
          acceptLabel="Accept"
          declineLabel="Decline"
          onAccept={acceptVideo}
          onDecline={declineVideo}
        />
      )}

      {video === "active" && (
        <VideoPanel
          localStream={localStream}
          remoteStream={remoteStream}
          onEnd={endVideo}
        />
      )}
    </main>
  );
}
