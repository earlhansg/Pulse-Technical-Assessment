"use client";

import { useEffect, useId, useRef, useState } from "react";
import ConnectionPrompt from "./ConnectionPrompt";
import { dotColor } from "./map-markers";

export interface ChatMessage {
  id: number;
  mine: boolean;
  text: string;
}

// A message starts a new group when it's the first one or the sender changed. Messages inside a
// group sit closer together, so a burst from one person reads as one turn.
export function groupStarts(messages: ChatMessage[]): boolean[] {
  return messages.map((m, i) => i === 0 || messages[i - 1].mine !== m.mine);
}

// Ending wipes the conversation for both sides (nothing is stored anywhere), so a stray click
// after a real exchange asks first. An empty chat has nothing to lose and ends at once.
export function shouldConfirmEnd(count: number): boolean {
  return count > 0;
}

// On a phone the chat is a bottom sheet that collapses to its handle and header, so the map
// shows again (#37). `from` is how many messages there were when it collapsed (null while open):
// what the stranger sent after that is unread. Your own messages never count.
export function unreadSince(messages: ChatMessage[], from: number | null): number {
  if (from === null) return 0;
  return messages.slice(from).filter((m) => !m.mine).length;
}

export function handleLabel(collapsed: boolean, unread: number): string {
  if (!collapsed) return "Hide messages";
  return unread > 0 ? `Show messages, ${unread} new` : "Show messages";
}

// Full class strings per state (the Tailwind scanner can't see assembled ones). The sheet keeps
// 60dvh so the map stays visible above it; collapsed it shrinks to its handle and header.
// `max-sm:` only: from 640 px the side panel always shows everything, even if it was collapsed
// on a phone before the window grew.
export const SHEET = {
  open: "h-[60dvh]",
  collapsed: "h-auto",
} as const;

export const CHAT_BODY = {
  open: "flex min-h-0 flex-1 flex-col",
  collapsed: "flex min-h-0 flex-1 flex-col max-sm:hidden",
} as const;

export default function ChatPanel({
  peerId,
  messages,
  connected,
  videoBusy,
  onSend,
  onStartVideo,
  onEnd,
}: {
  peerId: string;
  messages: ChatMessage[];
  connected: boolean;
  videoBusy: boolean;
  onSend: (text: string) => void;
  onStartVideo: () => void;
  onEnd: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const [collapsedAt, setCollapsedAt] = useState<number | null>(null);
  const collapsed = collapsedAt !== null;
  const unread = unreadSince(messages, collapsedAt);
  const bodyId = useId();
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const starts = groupStarts(messages);

  // Also on expand: a log hidden with display:none loses its scroll position, so reopening the
  // sheet would otherwise show the oldest messages instead of the ones just counted as new.
  // No collapsed guard: scrolling a hidden log does nothing, and a sheet collapsed on a phone
  // whose window then grows past 640 px shows its log again and must keep following it.
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, collapsed]);

  // The input is disabled while connecting, so it can only take focus after the render that
  // enables it: an effect on `connected` runs after that commit.
  useEffect(() => {
    if (connected) inputRef.current?.focus();
  }, [connected]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !connected) return;
    onSend(text);
    setDraft("");
  }

  function requestEnd() {
    if (shouldConfirmEnd(messages.length)) setConfirmingEnd(true);
    else onEnd();
  }

  function toggleSheet() {
    setCollapsedAt(collapsed ? null : messages.length);
  }

  // Under 640 px: a sheet along the bottom with the map above it. From 640 px: #36's full-height
  // panel on the right. Padded clear of the home indicator and a landscape notch.
  return (
    <div
      className={`${SHEET[collapsed ? "collapsed" : "open"]} absolute inset-x-0 bottom-0 z-20 flex flex-col rounded-t-card border-t surface-float pb-[env(safe-area-inset-bottom)] pr-[env(safe-area-inset-right)] text-fg max-sm:pl-[env(safe-area-inset-left)] sm:top-0 sm:left-auto sm:right-0 sm:h-auto sm:w-full sm:max-w-md sm:rounded-none sm:border-t-0 sm:border-l sm:pt-[env(safe-area-inset-top)]`}
    >
      <SheetHandle collapsed={collapsed} unread={unread} controls={bodyId} onToggle={toggleSheet} />
      <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          {/* The same colour as this stranger's dot on the map, computed from their public
              handle on this device. It is never stored or sent. */}
          <span
            aria-hidden="true"
            className="size-8 shrink-0 rounded-full"
            style={{ backgroundColor: dotColor(peerId) }}
          />
          <div className="min-w-0">
            <p className="font-semibold">Stranger</p>
            <p className="flex items-center gap-1.5 text-xs text-fg-muted">
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${connected ? "bg-accent" : "bg-fg-muted"}`}
              />
              <span>{connected ? "Connected" : "Connecting…"}</span>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={onStartVideo}
            disabled={!connected || videoBusy}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-pill border border-line-strong px-3 py-1.5 text-sm hover:border-line-hover disabled:opacity-40"
          >
            <VideoIcon />
            <span>Video</span>
          </button>
          <button
            type="button"
            onClick={requestEnd}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-pill bg-danger px-3 py-1.5 text-sm font-medium text-on-danger hover:bg-danger-hover"
          >
            <EndIcon />
            <span>End</span>
          </button>
        </div>
      </header>

      <div id={bodyId} className={CHAT_BODY[collapsed ? "collapsed" : "open"]}>
        <div className="flex-1 overflow-y-auto p-4">
          {messages.length === 0 && (
            <p className="mt-8 text-center text-sm text-fg-muted">
              Say hello. Messages are peer-to-peer and never stored.
            </p>
          )}
          {messages.map((m, i) => (
            <div
              key={m.id}
              className={`chat-message-in flex ${m.mine ? "justify-end" : "justify-start"}${
                i === 0 ? "" : starts[i] ? " mt-3" : " mt-1"
              }`}
            >
              <span
                className={`max-w-[80%] rounded-card px-3 py-2 text-sm ${
                  m.mine
                    ? "bg-accent text-on-accent"
                    : "bg-raised text-fg"
                }`}
              >
                {m.text}
              </span>
            </div>
          ))}
          <div ref={endRef} />
        </div>

        <form onSubmit={submit} className="flex gap-2 border-t border-line p-3">
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={connected ? "Type a message…" : "Connecting…"}
            disabled={!connected}
            aria-label="Message"
            className="min-h-11 flex-1 rounded-pill bg-surface px-4 py-2 text-sm placeholder:text-fg-muted disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!connected || !draft.trim()}
            className="min-h-11 rounded-pill bg-accent px-4 py-2 text-sm font-semibold text-on-accent disabled:opacity-40"
          >
            Send
          </button>
        </form>
      </div>

      {/* The #32 dialog: focus starts on Keep chatting, so an Enter meant for "send" can't end
          the chat. Closed by unmounting; if the stranger hangs up first, the whole panel goes. */}
      {confirmingEnd && (
        <ConnectionPrompt
          title="End this chat?"
          subtitle="Your messages disappear for both of you. Nothing is saved."
          acceptLabel="End chat"
          declineLabel="Keep chatting"
          onAccept={onEnd}
          onDecline={() => setConfirmingEnd(false)}
        />
      )}
    </div>
  );
}

// The sheet's grab handle: a full-width 44 px button above the header, only on a phone. Its name
// says what it does and how much is waiting; the visible "N new" badge repeats that for sight.
export function SheetHandle({
  collapsed,
  unread,
  controls,
  onToggle,
}: {
  collapsed: boolean;
  unread: number;
  controls: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      aria-controls={controls}
      aria-label={handleLabel(collapsed, unread)}
      onClick={onToggle}
      className="flex min-h-11 w-full shrink-0 items-center justify-center gap-2 rounded-t-card text-fg-muted sm:hidden"
    >
      <span aria-hidden="true" className="h-1 w-10 rounded-pill bg-line-strong" />
      {unread > 0 && (
        <span
          aria-hidden="true"
          className="rounded-pill bg-accent px-2 text-xs font-semibold text-on-accent"
        >
          {`${unread} new`}
        </span>
      )}
      <ChevronIcon up={collapsed} />
    </button>
  );
}

function ChevronIcon({ up }: { up: boolean }) {
  return (
    <svg {...iconProps} className={up ? "size-4 shrink-0 rotate-180" : "size-4 shrink-0"}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

const iconProps = {
  "aria-hidden": true,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  className: "size-4 shrink-0",
} as const;

function VideoIcon() {
  return (
    <svg {...iconProps}>
      <rect x="2" y="6" width="14" height="12" rx="2" />
      <path d="m16 10 6-3v10l-6-3" />
    </svg>
  );
}

function EndIcon() {
  return (
    <svg {...iconProps}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}
