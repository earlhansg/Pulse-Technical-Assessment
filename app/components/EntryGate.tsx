"use client";

import { useRef, useState } from "react";
import {
  GEO_OPTIONS,
  GATE_ERRORS,
  locationErrorKind,
  type GateStatus,
  type GateErrorKind,
} from "./entry-gate";

export default function EntryGate({
  onReady,
}: {
  // Joins Pulse with the fix. It rejects when the join fails on the network (#42); the gate
  // shows that and offers Try again instead of staying busy forever.
  onReady: (lat: number, lng: number) => Promise<void>;
}) {
  const [status, setStatus] = useState<GateStatus>("idle");
  const [error, setError] = useState<GateErrorKind | null>(null);
  // A ref, not only state: two clicks in the same frame both still read status "idle", and a
  // second getCurrentPosition would race the first.
  const busyRef = useRef(false);

  function fail(kind: GateErrorKind) {
    busyRef.current = false;
    setError(kind);
    setStatus("error");
  }

  function enter() {
    if (busyRef.current) return;
    if (!("geolocation" in navigator)) {
      fail("unsupported");
      return;
    }
    busyRef.current = true;
    setError(null);
    setStatus("locating");
    navigator.geolocation.getCurrentPosition(
      (pos) => onReady(pos.coords.latitude, pos.coords.longitude).catch(() => fail("unreachable")),
      (err) => fail(locationErrorKind(err.code)),
      GEO_OPTIONS,
    );
  }

  return <EntryGateView status={status} error={error} onEnter={enter} />;
}

const TRUST_POINTS = [
  { icon: "anon", text: "Anonymous. No sign-up, no name, nothing stored." },
  { icon: "pin", text: "Your dot sits 1–3 km from where you really are." },
  { icon: "p2p", text: "Chat and video go peer-to-peer, never through our server." },
] as const;

// Where the backdrop's dots sit (percent of the screen) and how they stagger. Fixed, so the
// server and client render the same markup.
const BACKDROP_DOTS = [
  { top: 18, left: 14, delay: 0 },
  { top: 30, left: 78, delay: 1.2 },
  { top: 64, left: 22, delay: 2.1 },
  { top: 74, left: 70, delay: 0.6 },
  { top: 12, left: 52, delay: 3 },
  { top: 8, left: 92, delay: 1.8 },
  { top: 86, left: 40, delay: 2.6 },
  { top: 94, left: 8, delay: 3.4 },
] as const;

// Props-only, so each state renders and is tested without a browser.
export function EntryGateView({
  status,
  error,
  onEnter,
}: {
  status: GateStatus;
  error: GateErrorKind | null;
  onEnter: () => void;
}) {
  const locating = status === "locating";
  const message = status === "error" && error ? GATE_ERRORS[error] : null;
  // Nothing in the page can fix a browser without geolocation, so it gets no retry.
  const canRetry = error !== "unsupported";

  return (
    <div className="relative flex min-h-dvh flex-1 flex-col items-center justify-center overflow-hidden bg-canvas px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-fg">
      <div className="entry-backdrop" aria-hidden="true">
        {BACKDROP_DOTS.map((d, i) => (
          <span
            key={i}
            className="entry-backdrop-dot"
            style={{ top: `${d.top}%`, left: `${d.left}%`, animationDelay: `${d.delay}s` }}
          />
        ))}
      </div>

      <div className="relative flex w-full max-w-md flex-col items-center gap-8">
        <div className="text-center">
          <h1 className="text-4xl font-bold tracking-tight">Pulse</h1>
          <p className="mt-2 text-balance text-fg-secondary">
            See who else is online right now, as dots on a globe, and tap one to talk.
          </p>
        </div>

        <ul className="flex w-full flex-col gap-3 text-sm text-fg-secondary">
          {TRUST_POINTS.map((p) => (
            <li key={p.icon} className="flex items-start gap-3">
              <TrustIcon kind={p.icon} />
              <span>{p.text}</span>
            </li>
          ))}
        </ul>

        <div className="flex w-full flex-col items-center gap-4">
        {(status !== "error" || canRetry) && (
          <button
            type="button"
            onClick={onEnter}
            aria-disabled={locating || undefined}
            aria-busy={locating || undefined}
            className="inline-flex items-center gap-2 rounded-pill bg-accent px-8 py-3 font-semibold text-on-accent transition ease-standard hover:bg-accent-hover aria-disabled:cursor-progress aria-disabled:opacity-70 aria-disabled:hover:bg-accent"
          >
            {locating && <span className="entry-spinner" aria-hidden="true" />}
            {locating ? "Finding your location…" : status === "error" ? "Try again" : "Enter Pulse"}
          </button>
        )}

        {/* Always mounted and empty at first, so a screen reader announces the message when it
            appears. The button stays outside it: a live region shouldn't hold a control. */}
        <div role="status" className="w-full">
          {message && (
            <div className="rounded-card border border-line-strong bg-surface p-4 text-sm">
              <p className="font-semibold text-danger-fg">{message.title}</p>
              <p className="mt-1 text-fg-secondary">{message.body}</p>
            </div>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}

function TrustIcon({ kind }: { kind: (typeof TRUST_POINTS)[number]["icon"] }) {
  const common = {
    "aria-hidden": true,
    width: 20,
    height: 20,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className: "mt-px shrink-0 text-accent",
  };
  if (kind === "anon") {
    return (
      <svg {...common}>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </svg>
    );
  }
  if (kind === "pin") {
    return (
      <svg {...common}>
        <path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
        <circle cx="12" cy="10" r="2.5" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="5" cy="12" r="2.5" />
      <circle cx="19" cy="12" r="2.5" />
      <path d="M7.5 12h9" />
    </svg>
  );
}
