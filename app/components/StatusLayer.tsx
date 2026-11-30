"use client";

import { useEffect, useState } from "react";
import { secondsLeft, type Notice, type NoticeType } from "@/lib/notice-queue";
import { REQUEST_TIMEOUT_MS } from "@/lib/presence";

// Every status message over the map, in one stack at the top: what is pending (our request, our
// video request) and the latest notice from the queue (lib/notice-queue.ts). The stack is one
// polite live region, mounted even when empty: a region that appears with its text is often not
// announced.
export default function StatusLayer({
  notice,
  request,
  videoWaiting,
  onCancel,
}: {
  notice: Notice | null;
  request: { startedAt: number } | null;
  videoWaiting: boolean;
  onCancel: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute left-1/2 top-[calc(5rem+env(safe-area-inset-top))] z-30 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-2"
    >
      {request && <RequestCard startedAt={request.startedAt} onCancel={onCancel} />}
      {videoWaiting && (
        <div className="rounded-pill border surface-float px-4 py-2 text-sm text-fg">
          Waiting for them to accept video…
        </div>
      )}
      {/* Keyed so each notice mounts fresh and plays its entrance once. */}
      {notice && <Toast key={notice.id} notice={notice} />}
    </div>
  );
}

function RequestCard({ startedAt, onCancel }: { startedAt: number; onCancel: () => void }) {
  // The clock is read in the initializer and the interval, never during render.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  // Same start and timeout as the timer in app/page.tsx, so the card hits 0 when it gives up.
  const left = secondsLeft(startedAt, now, REQUEST_TIMEOUT_MS);
  const share = (left * 1000) / REQUEST_TIMEOUT_MS;

  return (
    <div className="pointer-events-auto w-80 max-w-full overflow-hidden rounded-card border surface-float text-sm text-fg">
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="flex-1">Waiting for them to accept</span>
        {/* Hidden from screen readers: a polite region would read every tick. */}
        <span aria-hidden="true" className="tabular-nums text-fg-muted">{left} s</span>
        <button
          onClick={onCancel}
          className="min-h-11 rounded-pill bg-control px-4 py-1 text-xs hover:bg-control-hover"
        >
          Cancel
        </button>
      </div>
      <div aria-hidden="true" className="h-0.5 bg-line">
        <div
          className="h-full bg-accent transition-[width] duration-300 ease-linear"
          style={{ width: `${share * 100}%` }}
        />
      </div>
    </div>
  );
}

const LABEL: Record<NoticeType, string> = { info: "Info", success: "Done", warning: "Warning" };
const ICON_COLOR: Record<NoticeType, string> = {
  info: "text-fg-muted",
  success: "text-accent",
  warning: "text-warning",
};

function Toast({ notice }: { notice: Notice }) {
  return (
    <div
      data-type={notice.type}
      className="status-toast flex items-center gap-2 rounded-pill border surface-float px-4 py-2 text-sm text-fg"
    >
      <Icon type={notice.type} />
      <span className="sr-only">{LABEL[notice.type]}: </span>
      {notice.text}
    </div>
  );
}

// Inline SVGs (no icon dependency): a circled "i", a circled check, a triangle with "!".
function Icon({ type }: { type: NoticeType }) {
  return (
    <svg
      data-icon={type}
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-4 shrink-0 ${ICON_COLOR[type]}`}
    >
      {type === "info" && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5M12 8h.01" />
        </>
      )}
      {type === "success" && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m8.5 12 2.5 2.5 4.5-5" />
        </>
      )}
      {type === "warning" && (
        <>
          <path d="M10.3 4.2 2.7 17.5A2 2 0 0 0 4.4 20.5h15.2a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z" />
          <path d="M12 10v4M12 17h.01" />
        </>
      )}
    </svg>
  );
}
