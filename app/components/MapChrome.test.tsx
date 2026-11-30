import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MapChrome, { HINT_MS, hintVisible } from "./MapChrome";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

function render(props: Partial<Parameters<typeof MapChrome>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(MapChrome, { others: 2, idle: true, tapped: false, ...props }),
  );
}

const HINT = "Tap a dot to say hi";

describe("MapChrome top bar", () => {
  it("names Pulse, counts everyone online including you, and shows the privacy badge", () => {
    const html = render({ others: 2 });
    expect(html).toMatch(/<header[^>]*>/);
    expect(html).toContain(">Pulse<");
    // D1: the count includes you, so a lone visitor reads "1 online", not "0 online".
    expect(html).toContain(">3 online<");
    expect(render({ others: 0 })).toContain(">1 online<");
    expect(html).toContain("Location offset 1–3 km · nothing stored");
  });

  it("keeps the count out of any live region: it changes on every poll", () => {
    expect(render()).not.toMatch(/aria-live|role="status"/);
  });

  it("floats on the shared surface, under the chat panel (z-20) and clear of the status stack", () => {
    const bar = render().match(/<header[^>]*class="([^"]*)"/)?.[1] ?? "";
    expect(bar).toContain("surface-float");
    expect(bar).toMatch(/\bz-10\b/);
    // Content-width at the top-left, never a full-width strip the desktop chat would cut. The
    // corner offset is 0.75rem, or the notch's inset when that is larger (#37).
    const tokens = bar.split(/\s+/);
    expect(tokens).toContain("top-[max(0.75rem,env(safe-area-inset-top))]");
    expect(tokens).toContain("left-[max(0.75rem,env(safe-area-inset-left))]");
    expect(bar).not.toMatch(/\b(?:inset-x-0|right-0|w-full)\b/);
  });
});

describe("MapChrome legend", () => {
  it("explains You, Available and Busy with the map's own marker classes", () => {
    const html = render();
    const legend = html.match(/<ul[^>]*aria-label="Map legend"[^>]*>(.*?)<\/ul>/)?.[1] ?? "";
    expect(legend).toMatch(/class="pulse-me-core[ "][^>]*><\/span>.*?You/);
    expect(legend).toMatch(/class="pulse-dot-core"[^>]*><\/span>.*Available/);
    expect(legend).toMatch(/class="pulse-dot-core is-busy"[^>]*><\/span>.*Busy/);
    // The swatches are drawn; the words carry the meaning.
    expect(legend.match(/aria-hidden="true"/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("colours an available swatch like a real peer dot (dotColor), not a fixed literal", () => {
    expect(flat(read("app/components/MapChrome.tsx"))).toMatch(/style=\{\{ color: dotColor\(/);
  });
});

describe("first-run hint", () => {
  it("shows only while idle, with someone to tap, before the first tap and before it expires", () => {
    const base = { idle: true, others: 1, tapped: false, expired: false };
    expect(hintVisible(base)).toBe(true);
    expect(hintVisible({ ...base, idle: false })).toBe(false);
    // D2: no dot to tap, no hint.
    expect(hintVisible({ ...base, others: 0 })).toBe(false);
    expect(hintVisible({ ...base, tapped: true })).toBe(false);
    expect(hintVisible({ ...base, expired: true })).toBe(false);
  });

  it("renders the hint from the same rule", () => {
    expect(render()).toContain(HINT);
    expect(render({ tapped: true })).not.toContain(HINT);
    expect(render({ idle: false })).not.toContain(HINT);
    expect(render({ others: 0 })).not.toContain(HINT);
  });

  it("expires after 8 s of being shown, held in React state only", () => {
    expect(HINT_MS).toBe(8000);
    const src = flat(read("app/components/MapChrome.tsx"));
    expect(src).toContain("setTimeout(() => setExpired(true), HINT_MS)");
    expect(src).toContain("return () => clearTimeout(");
    // Session memory only: nothing about the hint is stored.
    expect(src).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
  });

  it("is dismissed by the first real request: page.tsx marks the tap, then connects", () => {
    const page = flat(read("app/page.tsx"));
    expect(page).toMatch(
      /onPeerClick=\{\(id\) => \{ setTapped\(true\); requestConnection\(id\); \}\}/,
    );
    expect(page).toMatch(/<MapChrome others=\{peers\.length\} idle=\{conn\.kind === "idle"\} tapped=\{tapped\} \/>/);
  });
});
