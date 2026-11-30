import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ChatPanel, {
  CHAT_BODY,
  SHEET,
  SheetHandle,
  groupStarts,
  handleLabel,
  shouldConfirmEnd,
  unreadSince,
  type ChatMessage,
} from "./ChatPanel";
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


describe("ChatPanel on a phone (#37)", () => {
  const rootClass = (html: string) => (html.match(/^<div class="([^"]*)"/)?.[1] ?? "").split(/\s+/);

  it("is a bottom sheet under 640 px and the side panel from 640 px", () => {
    const cls = rootClass(render());
    // Phone: full width along the bottom, the map visible above its 60dvh.
    for (const c of ["absolute", "inset-x-0", "bottom-0", "h-[60dvh]", "rounded-t-card", "border-t"]) {
      expect(cls).toContain(c);
    }
    // 640 px and up: back to #36's full-height panel on the right.
    for (const c of [
      "sm:left-auto",
      "sm:top-0",
      "sm:right-0",
      "sm:h-auto",
      "sm:w-full",
      "sm:max-w-md",
      "sm:rounded-none",
      "sm:border-t-0",
      "sm:border-l",
    ]) {
      expect(cls).toContain(c);
    }
    // Clear of the home indicator, a landscape notch, and (as a side panel) the status bar.
    for (const c of [
      "pb-[env(safe-area-inset-bottom)]",
      "pr-[env(safe-area-inset-right)]",
      "max-sm:pl-[env(safe-area-inset-left)]",
      "sm:pt-[env(safe-area-inset-top)]",
    ]) {
      expect(cls).toContain(c);
    }
  });

  it("collapses to the handle and header, and only below 640 px", () => {
    const open = CHAT_BODY.open.split(" ");
    const collapsed = CHAT_BODY.collapsed.split(" ");
    expect(open).not.toContain("hidden");
    expect(open).not.toContain("max-sm:hidden");
    // max-sm: so a sheet collapsed on a phone still shows everything once the window is wide.
    expect(collapsed).toContain("max-sm:hidden");
    expect(collapsed).not.toContain("hidden");
    expect(SHEET.open.split(" ")).toContain("h-[60dvh]");
    expect(SHEET.collapsed.split(" ")).not.toContain("h-[60dvh]");
    expect(flat).toContain('className={`${SHEET[collapsed ? "collapsed" : "open"]} ');
    expect(flat).toContain('<div id={bodyId} className={CHAT_BODY[collapsed ? "collapsed" : "open"]}>');
  });

  it("puts the message log and the input inside the part that collapses", () => {
    const html = render();
    const id = html.match(/<div id="([^"]+)" class="[^"]*"/)?.[1] ?? "";
    expect(id).not.toBe("");
    const body = html.slice(html.indexOf(`<div id="${id}"`));
    expect(body).toContain("Say hello.");
    expect(body).toMatch(/<input[^>]*aria-label="Message"/);
    // The header (Video, End) stays outside, so a collapsed sheet can still end the chat.
    expect(body).not.toContain("<span>End</span>");
  });

  it("has a handle button, shown only on a phone, that controls the collapsing part", () => {
    const html = render();
    const handle = html.match(/<button type="button" aria-expanded="[^"]*"[^>]*>/)?.[0] ?? "";
    expect(handle).toContain('aria-expanded="true"');
    expect(handle).toContain('aria-label="Hide messages"');
    const controls = handle.match(/aria-controls="([^"]+)"/)?.[1];
    expect(html).toContain(`<div id="${controls}"`);
    const cls = handle.match(/class="([^"]*)"/)?.[1].split(/\s+/) ?? [];
    expect(cls).toContain("sm:hidden");
    expect(cls).toContain("min-h-11");
    expect(flat).toContain(
      "<SheetHandle collapsed={collapsed} unread={unread} controls={bodyId} onToggle={toggleSheet} />",
    );
    expect(flat).toContain(
      "function toggleSheet() { setCollapsedAt(collapsed ? null : messages.length); }",
    );
    expect(flat).toContain("const unread = unreadSince(messages, collapsedAt);");
    // Reopening scrolls to the newest message: a display:none log lost its scroll position.
    expect(flat).toContain(
      'useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, collapsed]);',
    );
  });

  it("shows how many messages arrived while collapsed", () => {
    const html = renderToStaticMarkup(
      createElement(SheetHandle, { collapsed: true, unread: 2, controls: "b", onToggle: noop }),
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="Show messages, 2 new"');
    expect(html).toMatch(/aria-hidden="true"[^>]*>2 new</);
    const none = renderToStaticMarkup(
      createElement(SheetHandle, { collapsed: true, unread: 0, controls: "b", onToggle: noop }),
    );
    expect(none).not.toContain(" new<");
    expect(flat).toMatch(/<button type="button" aria-expanded=\{!collapsed\} aria-controls=\{controls\} aria-label=\{handleLabel\(collapsed, unread\)\} onClick=\{onToggle\}/);
  });

  it("counts only the stranger's messages since the sheet was collapsed", () => {
    const msgs = [msg(1, false), msg(2, true), msg(3, false), msg(4, true), msg(5, false)];
    expect(unreadSince(msgs, null)).toBe(0);
    expect(unreadSince(msgs, 5)).toBe(0);
    expect(unreadSince(msgs, 2)).toBe(2);
    expect(unreadSince(msgs, 0)).toBe(3);
    expect(handleLabel(false, 0)).toBe("Hide messages");
    expect(handleLabel(true, 0)).toBe("Show messages");
    expect(handleLabel(true, 2)).toBe("Show messages, 2 new");
    expect(handleLabel(true, 1)).toBe("Show messages, 1 new");
  });
});
