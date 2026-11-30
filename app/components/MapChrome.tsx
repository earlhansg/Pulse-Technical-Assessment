"use client";

import { useEffect, useState } from "react";
import { dotColor } from "./map-markers";

// How long the first-run hint stays up once it has something to point at.
export const HINT_MS = 8000;

// The hint points at a dot, so it needs one to tap (D2), and it is for the idle map only: a
// request, a prompt or a chat already shows what to do next.
export function hintVisible(s: { idle: boolean; others: number; tapped: boolean; expired: boolean }) {
  return s.idle && s.others > 0 && !s.tapped && !s.expired;
}

// What the map says about itself (#35): what Pulse is, who is online, the privacy promise, how to
// start, and what the dots mean. Everything here sits under the chat panel (z-20) and above the
// map, and the top bar ends well above the status stack (top-20).
export default function MapChrome({
  others,
  idle,
  tapped,
}: {
  // Peers on the map, not counting you.
  others: number;
  idle: boolean;
  // A request was sent this session. Lives in the page's state only, so nothing is stored.
  tapped: boolean;
}) {
  const [expired, setExpired] = useState(false);
  const eligible = idle && others > 0 && !tapped;
  // The clock only runs while the hint is up, so a slow first poll doesn't eat its time.
  useEffect(() => {
    if (!eligible || expired) return;
    const id = setTimeout(() => setExpired(true), HINT_MS);
    return () => clearTimeout(id);
  }, [eligible, expired]);
  const showHint = hintVisible({ idle, others, tapped, expired });

  return (
    <>
      <header className="pointer-events-none absolute left-[max(0.75rem,env(safe-area-inset-left))] top-[max(0.75rem,env(safe-area-inset-top))] z-10 flex max-w-[calc(100vw-1.5rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-card border surface-float px-4 py-2 text-xs text-fg-secondary">
        <span className="text-sm font-semibold text-fg">Pulse</span>
        {/* Not a live region: the count changes on every poll. You are counted too (D1). */}
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-1.5 rounded-pill bg-accent" />
          <span className="tabular-nums">{others + 1} online</span>
        </span>
        <span className="flex items-center gap-1.5 text-fg-muted">
          <LockIcon />
          <span>Location offset 1–3 km · nothing stored</span>
        </span>
        {/* Room for the Phase 4 feature's control, at the end of the bar. */}
      </header>

      {showHint && (
        <p className="pointer-events-none absolute bottom-[calc(6rem+env(safe-area-inset-bottom))] left-1/2 z-10 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 animate-toast-in rounded-pill border surface-float px-4 py-2 text-sm text-fg">
          Tap a dot to say hi
        </p>
      )}

      <ul
        aria-label="Map legend"
        className="pointer-events-none absolute bottom-[calc(2.25rem+env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-10 flex items-center gap-3 rounded-pill border surface-float px-3 py-1.5 text-xs text-fg-secondary"
      >
        <li className="flex items-center gap-1.5">
          {/* The real marker is 28px with its halo: scaled to the legend's 16px row. */}
          <span aria-hidden="true" className="grid size-4 place-items-center">
            <span className="pulse-me-core scale-[0.55]"></span>
          </span>
          You
        </li>
        <li className="flex items-center gap-1.5">
          {/* A real peer dot's look, in a peer's hue: each person has their own colour. */}
          <span aria-hidden="true" className="grid size-4 place-items-center">
            <span className="pulse-dot-core" style={{ color: dotColor("available") }}></span>
          </span>
          Available
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="grid size-4 place-items-center">
            <span className="pulse-dot-core is-busy"></span>
          </span>
          Busy
        </li>
      </ul>
    </>
  );
}

function LockIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0"
    >
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}
