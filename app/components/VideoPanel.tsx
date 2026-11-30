"use client";

import { useEffect, useRef, useState } from "react";

// PeerSession.startVideo sends these same track objects, so a disabled track goes out as
// silence or a black frame with no renegotiation and no message to the stranger (#34).
export function setTrackKind(
  stream: MediaStream | null,
  kind: "audio" | "video",
  enabled: boolean,
) {
  if (!stream) return;
  const tracks = kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks();
  for (const track of tracks) track.enabled = enabled;
}

const isOff = (tracks: MediaStreamTrack[] | undefined) =>
  !!tracks?.length && tracks.every((t) => !t.enabled);

export default function VideoPanel({
  localStream,
  remoteStream,
  onEnd,
}: {
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  onEnd: () => void;
}) {
  const localRef = useRef<HTMLVideoElement>(null);
  const remoteRef = useRef<HTMLVideoElement>(null);
  // The panel mounts per call with that call's fresh tracks, so the tracks are the truth to
  // start from; after that only these buttons change them.
  const [muted, setMuted] = useState(() => isOff(localStream?.getAudioTracks()));
  const [cameraOff, setCameraOff] = useState(() => isOff(localStream?.getVideoTracks()));
  const hasAudio = !!localStream?.getAudioTracks().length;
  const hasVideo = !!localStream?.getVideoTracks().length;

  useEffect(() => {
    if (localRef.current && localRef.current.srcObject !== localStream) {
      localRef.current.srcObject = localStream;
    }
  }, [localStream]);

  useEffect(() => {
    if (remoteRef.current && remoteRef.current.srcObject !== remoteStream) {
      remoteRef.current.srcObject = remoteStream;
    }
  }, [remoteStream]);

  function toggleMute() {
    setTrackKind(localStream, "audio", muted);
    setMuted(!muted);
  }

  function toggleCamera() {
    setTrackKind(localStream, "video", cameraOff);
    setCameraOff(!cameraOff);
  }

  const toggleClass = (pressed: boolean) =>
    `rounded-pill px-5 py-3 font-semibold disabled:opacity-50 ${
      pressed
        ? "bg-fg text-canvas hover:bg-fg-secondary"
        : "bg-control text-fg hover:bg-control-hover"
    }`;

  return (
    <div data-video-panel className="absolute inset-0 z-30 flex flex-col bg-void">
      {/* min-h-0 lets this flex item shrink below the video's 4:3 height at full width (#49).
          Without it, a landscape window pushes the controls bar and the preview off-screen. */}
      <div className="relative min-h-0 flex-1">
        {/* Remote (full screen) */}
        <video
          ref={remoteRef}
          autoPlay
          playsInline
          className="h-full w-full bg-surface object-cover"
        />
        {!remoteStream && (
          <div
            role="status"
            className="absolute inset-0 flex items-center justify-center text-fg-muted"
          >
            Connecting video…
          </div>
        )}
        {/* Local (picture-in-picture). Mirrored like a mirror; the transform is display only,
            so the stranger still gets the unmirrored camera. */}
        <div className="absolute bottom-4 right-[max(1rem,env(safe-area-inset-right))] h-40 w-28 overflow-hidden rounded-tile border border-line-strong bg-raised">
          <video
            ref={localRef}
            autoPlay
            playsInline
            muted
            className="h-full w-full -scale-x-100 object-cover"
          />
          {cameraOff && (
            <div className="absolute inset-0 flex items-center justify-center bg-raised p-2 text-center text-xs text-fg-muted">
              Camera is off
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap justify-center gap-3 bg-canvas px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          aria-pressed={muted}
          disabled={!hasAudio}
          onClick={toggleMute}
          className={toggleClass(muted)}
        >
          Mute
        </button>
        <button
          type="button"
          aria-pressed={cameraOff}
          disabled={!hasVideo}
          onClick={toggleCamera}
          className={toggleClass(cameraOff)}
        >
          Camera off
        </button>
        <button
          type="button"
          onClick={onEnd}
          className="rounded-pill bg-danger px-8 py-3 font-semibold text-on-danger hover:bg-danger-hover"
        >
          End video
        </button>
      </div>
    </div>
  );
}
