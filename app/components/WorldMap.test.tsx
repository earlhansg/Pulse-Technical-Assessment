import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The hint is the only place the component names the env var.
const HINT = "NEXT_PUBLIC_MAPBOX_TOKEN</code>";

// The token is read once at module load, so each case stubs the env and imports a fresh copy.
// A server render runs no effects, so this checks the hint, not the map (which never starts here).
async function renderWithToken(token: string | undefined): Promise<string> {
  vi.stubEnv("NEXT_PUBLIC_MAPBOX_TOKEN", token);
  vi.resetModules();
  const { default: WorldMap } = await import("./WorldMap");
  return renderToStaticMarkup(
    createElement(WorldMap, { peers: [], me: null, onPeerClick: () => {}, canConnect: true }),
  );
}

describe("WorldMap setup hint", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("shows the setup hint when no token is set", async () => {
    expect(await renderWithToken(undefined)).toContain(HINT);
  });

  it("treats an empty token as missing", async () => {
    expect(await renderWithToken("")).toContain(HINT);
  });

  it("treats a whitespace-only token as missing", async () => {
    expect(await renderWithToken("   ")).toContain(HINT);
  });

  it("hides the hint when a token is set", async () => {
    expect(await renderWithToken("pk.test-token")).not.toContain(HINT);
  });
});

// A fallback token in source would hide the hint again, and the next one might be real.
describe("Mapbox token in source", () => {
  it("is never hard-coded under app/ or lib/", () => {
    const root = join(__dirname, "..", "..");
    const files = ["app", "lib"].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.(ts|tsx)$/.test(f))
        .map((f) => join(root, dir, f)),
    );
    expect(files.length).toBeGreaterThan(0);
    // A real Mapbox token is "pk." + a base64url JWT, so its payload starts with "eyJ".
    const offenders = files.filter((f) => /pk\.eyJ/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
