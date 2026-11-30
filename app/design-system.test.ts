import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ChatPanel from "@/app/components/ChatPanel";
import ConnectionPrompt from "@/app/components/ConnectionPrompt";
import StatusLayer from "@/app/components/StatusLayer";
import MapChrome from "@/app/components/MapChrome";

// Styling has no runtime surface in node, so these tests read the sources. They guard the
// visual system (#29): every colour comes from a token in app/globals.css, and everything
// floating over the map shares one surface.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

// Every component, so a new one is scanned too.
const COMPONENTS = readdirSync(join(process.cwd(), "app/components"))
  .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
  .map((f) => `app/components/${f}`);

// Only the render part of the page: the logic above it never holds classes.
function pageRender() {
  const src = read("app/page.tsx");
  const start = src.lastIndexOf("<main");
  expect(start).toBeGreaterThan(0);
  return src.slice(start);
}

// A colour utility that names a default-palette colour instead of a token.
const RAW_PALETTE =
  /\b(?:bg|text|border(?:-[xytrbl])?|ring(?:-offset)?|outline|fill|stroke|from|via|to|divide|decoration|caret|accent|shadow|placeholder)-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|black|white)\b/g;

// A literal colour in an arbitrary-value class (`bg-[#fff]`) or an inline style. The peer dot
// colour is computed at runtime (`dotColor`), so it is not a literal and doesn't match.
const RAW_LITERAL = /-\[(?:#|rgb|hsl|oklch)|style=\{\{[^}]*(?:#[0-9a-f]{3,8}\b|rgba?\()/gi;

describe("design tokens", () => {
  it("no component or page render uses a raw palette class", () => {
    const hits: string[] = [];
    const sources = COMPONENTS.map((f) => [f, read(f)]).concat([["app/page.tsx", pageRender()]]);
    for (const [file, src] of sources) {
      for (const m of src.matchAll(RAW_PALETTE)) hits.push(`${file}: ${m[0]}`);
      for (const m of src.matchAll(RAW_LITERAL)) hits.push(`${file}: ${m[0]}`);
    }
    expect(COMPONENTS).toContain("app/components/ChatPanel.tsx");
    expect(hits).toEqual([]);
  });

  it("globals.css defines the tokens once in @theme and lets Geist render", () => {
    const css = read("app/globals.css");
    expect(css).not.toMatch(/font-family:\s*Arial/);
    expect(css.match(/@theme\s*\{/g)).toHaveLength(1);
    const theme = css.slice(css.search(/@theme\s*\{/));
    // The default palette is removed, so a raw palette class cannot compile.
    expect(theme).toContain("--color-*: initial;");
    for (const token of [
      "--color-canvas:",
      "--color-fg:",
      "--color-accent:",
      "--color-danger:",
      "--color-line:",
      "--color-float:",
      "--radius-card:",
      "--shadow-float:",
      "--ease-standard:",
      "--animate-pulse-ring:",
    ]) {
      expect(theme).toContain(token);
    }
    expect(css).toMatch(/@utility surface-float\s*\{/);
  });

  it("reduced motion stops the dot pulse", () => {
    const css = read("app/globals.css");
    const at = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(at).toBeGreaterThan(0);
    // The pulse lives on the inner core since #31 (Mapbox owns the marker root).
    expect(css.slice(at)).toMatch(/\.pulse-dot-core\s*\{[^}]*animation:\s*none/);
    // Same specificity as the base rule, so it only wins if it comes after it.
    expect(at).toBeGreaterThan(css.indexOf(".pulse-dot-core {"));
  });

  it("peer dots pulse in their own colour and show keyboard focus", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(/\.pulse-dot-core\s*\{[^}]*background:\s*currentColor/);
    expect(css).toMatch(/@keyframes pulse-ring\s*\{[^}]*currentColor/);
    expect(css).toMatch(/\.pulse-dot:focus-visible\s*\{[^}]*outline:/);
    // Hover and focus grow the core (the root's transform is Mapbox's).
    expect(css).toMatch(
      /\.pulse-dot:hover \.pulse-dot-core,\s*\.pulse-dot:focus-visible \.pulse-dot-core\s*\{[^}]*transform:\s*scale\(/,
    );
    // The marker root itself never animates: the pulse is the core's alone.
    expect(css).not.toMatch(/\.pulse-dot\s*\{[^}]*animation:/);
  });

  it("every control shows one token focus ring from the keyboard (#32)", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(
      /@layer base\s*\{[^@]*:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--color-accent\);[^}]*outline-offset:\s*2px/,
    );
    // Removing the outline is only allowed with a focus-visible replacement on the same element.
    const hits: string[] = [];
    const sources = COMPONENTS.map((f) => [f, read(f)]).concat([["app/page.tsx", pageRender()]]);
    for (const [file, src] of sources) {
      for (const cls of src.match(/className="[^"]*"/g) ?? []) {
        if (/\boutline-(?:none|hidden)\b/.test(cls) && !/\bfocus-visible:/.test(cls)) {
          hits.push(`${file}: ${cls}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("a busy dot changes more than its opacity", () => {
    const css = read("app/globals.css");
    const busy = css.match(/\.pulse-dot-core\.is-busy\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(busy).toMatch(/background:\s*transparent/);
    expect(busy).toMatch(/border-style:\s*dashed/);
    expect(busy).toMatch(/animation:\s*none/);
    // And a busy dot neither grows on hover/focus nor offers a pointer.
    expect(css).toMatch(/\.pulse-dot\[aria-disabled="true"\]\s*\{[^}]*cursor:\s*not-allowed/);
    expect(css).toMatch(
      /\.pulse-dot\[aria-disabled="true"\]:hover \.pulse-dot-core,\s*\.pulse-dot\[aria-disabled="true"\]:focus-visible \.pulse-dot-core\s*\{[^}]*transform:\s*none/,
    );
  });

  it("reduced motion shows a toast without sliding it in", () => {
    const css = read("app/globals.css");
    const at = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(css).toMatch(/\.status-toast\s*\{[^}]*animation:\s*var\(--animate-toast-in\)/);
    expect(css.slice(at)).toMatch(/\.status-toast\s*\{[^}]*animation:\s*none/);
    expect(at).toBeGreaterThan(css.indexOf(".status-toast {"));
    // The toast leaves by unmounting, so there is no exit animation to stop.
    expect(read("app/components/StatusLayer.tsx")).toContain('"status-toast');
  });

  it("the entry backdrop moves, and stands still with reduced motion (#33)", () => {
    const css = read("app/globals.css");
    const at = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(css).toMatch(/\.entry-backdrop-dot\s*\{[^}]*animation:/);
    // Only the reduce block itself, found by matching its braces, not the rest of the file.
    let depth = 0;
    let end = css.indexOf("{", at);
    for (; end < css.length; end++) {
      if (css[end] === "{") depth++;
      if (css[end] === "}" && --depth === 0) break;
    }
    const reduce = css.slice(at, end + 1);
    // The dots stand still, and so does the progress ring on the button while locating.
    const off = reduce.match(/([^{}]*)\{[^}]*animation:\s*none[^}]*\}/g) ?? [];
    expect(off.some((r) => /\.entry-backdrop-dot\b/.test(r))).toBe(true);
    expect(off.some((r) => /\.entry-spinner\b/.test(r))).toBe(true);
    expect(at).toBeGreaterThan(css.indexOf(".entry-backdrop-dot {"));
    expect(at).toBeGreaterThan(css.indexOf(".entry-spinner {"));
    expect(read("app/components/EntryGate.tsx")).toContain("entry-backdrop-dot");
  });
});

describe("shared floating surface", () => {
  const noop = () => {};

  it("prompt and chat panel use surface-float", () => {
    const prompt = renderToStaticMarkup(
      createElement(ConnectionPrompt, {
        title: "t",
        acceptLabel: "Accept",
        declineLabel: "Decline",
        onAccept: noop,
        onDecline: noop,
      }),
    );
    const chat = renderToStaticMarkup(
      createElement(ChatPanel, {
        peerId: "p",
        messages: [],
        connected: true,
        videoBusy: false,
        onSend: noop,
        onStartVideo: noop,
        onEnd: noop,
      }),
    );
    expect(prompt).toContain("surface-float");
    expect(chat).toContain("surface-float");
  });

  it("the status cards, the toast and the online count use surface-float", () => {
    // Request card, video-wait card and toast, all drawn by StatusLayer since #30.
    const status = renderToStaticMarkup(
      createElement(StatusLayer, {
        notice: { id: 1, text: "n", type: "info" },
        request: { startedAt: 0 },
        videoWaiting: true,
        onCancel: noop,
      }),
    );
    expect(status.match(/surface-float/g)?.length ?? 0).toBe(3);
  });

  it("the map chrome (top bar with the online count, hint, legend) uses surface-float (#35)", () => {
    const chrome = renderToStaticMarkup(
      createElement(MapChrome, { others: 1, idle: true, tapped: false }),
    );
    // Anchored to each element: the bar holding the count, the hint and the legend.
    expect(chrome).toMatch(/<header[^>]*\bsurface-float\b[^>]*>.*2 online/);
    expect(chrome).toMatch(/<p[^>]*\bsurface-float\b[^>]*>Tap a dot to say hi/);
    expect(chrome).toMatch(/<ul[^>]*aria-label="Map legend"[^>]*\bsurface-float\b/);
  });
});
