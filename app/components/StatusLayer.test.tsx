import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StatusLayer from "./StatusLayer";
import { REQUEST_TIMEOUT_MS } from "@/lib/presence";
import type { Notice, NoticeType } from "@/lib/notice-queue";

const NOW = 1_000_000;
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

function render(props: Partial<Parameters<typeof StatusLayer>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(StatusLayer, {
      notice: null,
      request: null,
      videoWaiting: false,
      onCancel: () => {},
      ...props,
    }),
  );
}

const notice = (type: NoticeType): Notice => ({ id: 1, text: `a ${type} notice`, type });

// The live region, as rendered.
const REGION = /<div[^>]*role="status"[^>]*aria-live="polite"[^>]*>/;

describe("StatusLayer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("keeps the live region mounted with nothing to say, so the first notice is announced", () => {
    expect(render()).toMatch(REGION);
  });

  it("announces each notice type in the live region with its own icon", () => {
    const glyphs = new Set<string>();
    for (const type of ["info", "success", "warning"] as const) {
      const html = render({ notice: notice(type) });
      const region = html.slice(html.search(REGION));
      expect(region).toContain(`a ${type} notice`);
      expect(region).toContain(`data-type="${type}"`);
      // The type is spoken too, not only drawn.
      expect(region).toMatch(/class="sr-only">[^<]+<\/span>/);
      const svg = region.match(/<svg([^>]*)>(.*?)<\/svg>/);
      expect(svg, type).not.toBeNull();
      expect(svg![1]).toContain('aria-hidden="true"');
      // What is drawn, not the label on it: three types, three different shapes.
      glyphs.add(svg![2]);
    }
    expect(glyphs.size).toBe(3);
  });

  it("shows a pending request as a card with a countdown from REQUEST_TIMEOUT_MS and Cancel", () => {
    const full = render({ request: { startedAt: NOW } });
    expect(full).toContain("Waiting for them to accept");
    expect(full).toContain(`${REQUEST_TIMEOUT_MS / 1000} s`);
    expect(full).toMatch(/<button[^>]*>Cancel<\/button>/);

    const later = render({ request: { startedAt: NOW - 12_000 } });
    expect(later).toContain(`${REQUEST_TIMEOUT_MS / 1000 - 12} s`);
    // The ticking number would be read out every second.
    expect(later).toMatch(/aria-hidden="true"[^>]*>\d+ s</);
  });

  // A server render drops handlers, so the wiring is read from the source.
  it("wires Cancel to the handler it is given", () => {
    expect(read("app/components/StatusLayer.tsx")).toMatch(/onClick=\{onCancel\}/);
  });

  it("shows the video wait and nothing else when only that is pending", () => {
    const html = render({ videoWaiting: true });
    expect(html).toContain("Waiting for them to accept video…");
    expect(html).not.toContain("Cancel");
  });
});

// The countdown's 250 ms tick runs in an effect, which a server render never starts: it is
// checked in the two-browser run (30 s → 20 s after 10 s, see NOTES.md #30).
describe("the page shows every status message through StatusLayer", () => {
  const page = read("app/page.tsx");

  it("renders StatusLayer with the request's cancel and no status markup of its own", () => {
    const render = page.slice(page.lastIndexOf("<main"));
    expect(render).toContain("<StatusLayer");
    expect(render).toMatch(/onCancel=\{cancelRequest\}/);
    expect(render).not.toMatch(/Requesting connection|Waiting for|>\s*\{notice\}/);
  });

  it("sends every notice through the queue", () => {
    // setNotice is only the queue's output; nothing sets a notice past it.
    expect(page.match(/setNotice\b/g)?.length).toBe(2); // declared, handed to the queue
    expect(page).toContain("createNoticeQueue(setNotice)");
    expect(page).not.toMatch(/window\.setTimeout\(\(\) => setNotice/);
  });

  it("uses none of the old wording", () => {
    for (const old of [
      "Connection failed (network).",
      "Stranger disconnected.",
      "Camera unavailable.",
      '"Video declined."',
      '"No answer."',
      "They stopped waiting.",
      "Request declined.",
      "You were offline for a moment",
    ]) {
      expect(page + read("lib/handshake.ts"), old).not.toContain(old);
    }
  });
});
