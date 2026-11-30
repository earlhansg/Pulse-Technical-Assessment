import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The root layout loads next/font, which doesn't run under vitest, so these read the source.
// Without `viewport-fit=cover` every `env(safe-area-inset-*)` in the app resolves to 0 (#37).

const source = readFileSync(join(process.cwd(), "app/layout.tsx"), "utf8");
const flat = source.replace(/\s+/g, " ");

describe("root layout on a phone (#37)", () => {
  it("opts into the safe areas and resizes for the on-screen keyboard", () => {
    const viewport = flat.match(/export const viewport: Viewport = \{([^}]*)\}/)?.[1] ?? "";
    expect(viewport).toContain('viewportFit: "cover"');
    expect(viewport).toContain('interactiveWidget: "resizes-content"');
  });

  it("sizes the body to the dynamic viewport height, not 100vh", () => {
    expect(source).toMatch(/<body className="[^"]*\bmin-h-dvh\b[^"]*"/);
    expect(source).not.toMatch(/\b(?:h-screen|min-h-screen|100vh)\b/);
  });
});
