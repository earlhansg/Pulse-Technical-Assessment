import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ConnectionPrompt from "./ConnectionPrompt";

// Both prompts (connection and video request) are this one component (#32). Effects and
// handlers don't run under renderToStaticMarkup, so the markup proves the dialog semantics and
// the source proves the Escape and open wiring; focus and inertness are checked in a browser.

const noop = () => {};
const render = (subtitle?: string) =>
  renderToStaticMarkup(
    createElement(ConnectionPrompt, {
      title: "Start video call?",
      subtitle,
      acceptLabel: "Accept",
      declineLabel: "Decline",
      onAccept: noop,
      onDecline: noop,
    }),
  );
const source = readFileSync(join(process.cwd(), "app/components/ConnectionPrompt.tsx"), "utf8");

describe("ConnectionPrompt is a modal dialog", () => {
  it("is a <dialog> with role, aria-modal and a label that points at its title", () => {
    const html = render();
    expect(html).toMatch(/^<dialog\b/);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    const labelledby = html.match(/aria-labelledby="([^"]+)"/)?.[1];
    expect(labelledby).toBeTruthy();
    expect(html).toMatch(new RegExp(`<h2[^>]*id="${labelledby}"[^>]*>Start video call\\?</h2>`));
  });

  it("describes itself by the subtitle only when there is one", () => {
    const html = render("The stranger wants to turn on video.");
    const describedby = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(describedby).toBeTruthy();
    expect(html).toMatch(new RegExp(`<p[^>]*id="${describedby}"[^>]*>The stranger wants`));
    expect(render()).not.toContain("aria-describedby");
  });

  it("opens with showModal, never a static open attribute", () => {
    // `open` in JSX would show it non-modal: no inert page, no Escape, no top layer.
    expect(render()).not.toMatch(/<dialog[^>]*\sopen/);
    expect(source).toContain(".showModal()");
  });

  it("puts Decline first and focuses it, so a stray Enter can't accept", () => {
    const html = render();
    const decline = html.indexOf(">Decline</button>");
    const accept = html.indexOf(">Accept</button>");
    expect(decline).toBeGreaterThan(0);
    expect(decline).toBeLessThan(accept);
    for (const b of html.match(/<button[^>]*>/g) ?? []) expect(b).toContain('type="button"');
    expect(source).toMatch(/ref=\{declineRef\}/);
    expect(source).toMatch(/declineRef\.current\?\.focus\(\)/);
  });

  it("Escape runs the one guarded Decline instead of closing the dialog itself", () => {
    expect(source).toMatch(/onCancel=\{\(e\) => \{\s*e\.preventDefault\(\);\s*decline\(\);/);
    // If the browser closes it anyway (a close watcher can skip preventDefault), that's a decline.
    // A stale `close` from a StrictMode remount must not decline a dialog that is open again.
    expect(source).toMatch(/onClose=\{\(\) => \{\s*if \(!dialogRef\.current\?\.open\) decline\(\);/);
    expect(source).toMatch(/onClick=\{decline\}/);
    expect(source).toMatch(/onClick=\{accept\}/);
    // One answer per prompt: Esc + click, or a double click, must not send two replies.
    expect(source).toMatch(/function answer\(.*\)\s*\{\s*if \(answeredRef\.current\) return;/);
  });

  it("gives focus back to where it was when it closes", () => {
    expect(source).toMatch(/const opener = document\.activeElement/);
    expect(source).toMatch(/opener\.isConnected\) opener\.focus\(\)/);
  });
});
