import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ChatPanel, { groupStarts, shouldConfirmEnd, type ChatMessage } from "./ChatPanel";
import ConnectionPrompt from "./ConnectionPrompt";
import { dotColor } from "./map-markers";

// The chat panel shows who you're talking to and how the call is going (#36). Effects and
// handlers don't run under renderToStaticMarkup, so the markup proves what renders, exported
// pure helpers carry the logic, and the source proves the wiring (focus on ready, End confirm).
// Focus and the dialog itself are checked in two real browsers.

const noop = () => {};
const PEER = "peer-handle-123";
const msg = (id: number, mine: boolean): ChatMessage => ({ id, mine, text: `m${id}` });
const render = (
  props: Partial<{ messages: ChatMessage[]; connected: boolean; videoBusy: boolean }> = {},
) =>
  renderToStaticMarkup(
    createElement(ChatPanel, {
      peerId: PEER,
      messages: [],
      connected: true,
      videoBusy: false,
      onSend: noop,
      onStartVideo: noop,
      onEnd: noop,
      ...props,
    }),
  );
const source = readFileSync(join(process.cwd(), "app/components/ChatPanel.tsx"), "utf8");
const flat = source.replace(/\s+/g, " ");
const button = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}(?:(?!</button>).)*</button>`))?.[0];

describe("ChatPanel header", () => {
  it("shows an avatar in the peer's map dot colour", () => {
    const html = render();
    const header = html.match(/<header[^>]*>.*<\/header>/)?.[0] ?? "";
    expect(header).toContain(`style="background-color:${dotColor(PEER)}"`);
    expect(header).toMatch(/<span aria-hidden="true"[^>]*style="background-color:hsl/);
  });

  it("says Connecting… until the channel opens, then Connected", () => {
    expect(render({ connected: false })).toContain(">Connecting…</span>");
    expect(render({ connected: false })).not.toContain(">Connected<");
    expect(render({ connected: true })).toContain(">Connected<");
  });
});

describe("ChatPanel focus", () => {
  it("moves focus to the message input when the connection becomes ready", () => {
    expect(flat).toContain(
      "useEffect(() => { if (connected) inputRef.current?.focus(); }, [connected]);",
    );
    expect(flat).toMatch(/<input ref=\{inputRef\}/);
  });

  it("names the input for screen readers, not just with a placeholder", () => {
    expect(render()).toMatch(/<input[^>]*aria-label="Message"/);
  });
});

describe("ChatPanel message grouping", () => {
  it("starts a group at the first message and at each change of sender", () => {
    expect(groupStarts([])).toEqual([]);
    expect(groupStarts([msg(1, true), msg(2, true), msg(3, false), msg(4, false), msg(5, true)])).toEqual(
      [true, false, true, false, true],
    );
  });

  it("spaces a group's messages tighter than the gap between groups, and animates each in", () => {
    const html = render({ messages: [msg(1, true), msg(2, true), msg(3, false)] });
    const rows = [...html.matchAll(/<div class="([^"]*chat-message-in[^"]*)"/g)].map((m) => m[1]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).not.toMatch(/\bmt-/);
    expect(rows[1]).toMatch(/\bmt-1\b/);
    expect(rows[2]).toMatch(/\bmt-3\b/);
  });

  it("has no entry animation under reduced motion", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toMatch(/\.chat-message-in \{\s*animation: var\(--animate-message-in\);/);
    // The class only moves if the token and its keyframes exist.
    expect(css).toMatch(/--animate-message-in: message-in \d+ms /);
    expect(css).toMatch(/@keyframes message-in \{\s*from \{\s*opacity: 0;/);
    const reduce = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduce).toMatch(/\.chat-message-in \{\s*animation: none;/);
  });
});

describe("ChatPanel actions", () => {
  it("renders Video and End as icon buttons with visible labels", () => {
    const html = render();
    for (const label of ["Video", "End"]) {
      const b = button(html, label) ?? "";
      expect(b).toMatch(/^<button type="button"/);
      expect(b).toMatch(/<svg aria-hidden="true"/);
      expect(b).toMatch(new RegExp(`<span>${label}</span>`));
    }
  });

  it("keeps Video disabled until connected, and while a call is already in progress", () => {
    const disabled = (html: string) => /^<button[^>]*\bdisabled=""/.test(button(html, "Video") ?? "");
    expect(disabled(render({ connected: false }))).toBe(true);
    expect(disabled(render({ connected: true, videoBusy: true }))).toBe(true);
    expect(disabled(render({ connected: true, videoBusy: false }))).toBe(false);
  });

  it("asks to confirm End only when the chat has messages", () => {
    expect(shouldConfirmEnd(0)).toBe(false);
    expect(shouldConfirmEnd(1)).toBe(true);
    expect(shouldConfirmEnd(12)).toBe(true);
  });

  it("wires End through the confirm: dialog with messages, straight to onEnd without", () => {
    expect(flat).toContain(
      "function requestEnd() { if (shouldConfirmEnd(messages.length)) setConfirmingEnd(true); else onEnd(); }",
    );
    expect(flat).toMatch(/<button type="button" onClick=\{requestEnd\}[^>]*>\s?<EndIcon \/>/);
    expect(flat).toContain(
      '{confirmingEnd && ( <ConnectionPrompt title="End this chat?" subtitle="Your messages disappear for both of you. Nothing is saved." acceptLabel="End chat" declineLabel="Keep chatting" onAccept={onEnd} onDecline={() => setConfirmingEnd(false)} /> )}',
    );
  });

  it("puts the safe answer on the focused button of the confirm", () => {
    // ConnectionPrompt focuses its decline button, so "Keep chatting" must be the decline label
    // and ending must be the accept: swapped, an Enter would end the chat.
    const html = renderToStaticMarkup(
      createElement(ConnectionPrompt, {
        title: "End this chat?",
        acceptLabel: "End chat",
        declineLabel: "Keep chatting",
        onAccept: noop,
        onDecline: noop,
      }),
    );
    const buttons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
    expect(buttons).toEqual(["Keep chatting", "End chat"]);
    expect(flat).toContain('acceptLabel="End chat" declineLabel="Keep chatting" onAccept={onEnd}');
  });

  it("does not open the confirm on first render", () => {
    expect(render({ messages: [msg(1, true)] })).not.toContain("<dialog");
  });
});
