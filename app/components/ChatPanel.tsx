"use client";

import { useEffect, useRef, useState } from "react";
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
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const starts = groupStarts(messages);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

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

  return (
    <div className="absolute inset-y-0 right-0 z-20 flex w-full max-w-md flex-col border-l surface-float text-fg">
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
