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

// No jsdom here and no WebGL anyway: the map code only runs in effects. These read the source for
// the few lines that decide the marker DOM and the globe, each proven by reverting it (#31).
describe("marker DOM and globe", () => {
  const src = readFileSync(join(__dirname, "WorldMap.tsx"), "utf8");

  it("builds markers without innerHTML or emoji", () => {
    expect(src).not.toMatch(/innerHTML/);
    expect(src).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(src).toMatch(/\.textContent = "You"/);
  });

  it("renders a globe and sets its fog once the style has loaded", () => {
    expect(src).toMatch(/projection: "globe"/);
    expect(src).toMatch(/on\("style\.load", \(\) => [^;]*setFog\(GLOBE_FOG\)/);
  });

  it("leaves the marker root to Mapbox (it rewrites its opacity on a globe)", () => {
    expect(src).not.toMatch(/getElement\(\)\.style/);
    expect(src).not.toMatch(/\.style\.(opacity|pointerEvents|transform)\b/);
  });

  it("peer dots are buttons, updated in place on every poll", () => {
    expect(src).toMatch(/createElement\("button"\)/);
    // The existing-marker branch moves it and re-applies its state; nothing is re-added.
    expect(src).toMatch(/marker\.setLngLat\(\[peer\.lng, peer\.lat\]\);\s*\n\s*applyPeerState\(/);
  });

  it("keeps its own role and label (Mapbox adds role=img / 'Map marker' when missing)", () => {
    // Both set before `new Marker`, which only fills in attributes the element lacks.
    expect(src).toMatch(/setAttribute\("role", "button"\)[^]*?applyPeerState\(el, peer\.busy\);\s*\n\s*marker = new mapboxgl\.Marker/);
  });

  it("creates exactly one map, once (every new Map is a billed load)", () => {
    expect(src.match(/new mapboxgl\.Map\(/g)?.length).toBe(1);
    // The init effect has no dependencies, so it never re-runs to build a second map.
    expect(src).toMatch(/mapRef\.current = map;\s*\n\s*\}\)\(\);[^]*?\n  \}, \[\]\);/);
  });

  it("flies or jumps once, by the user's reduced-motion setting", () => {
    expect(src).toMatch(
      /introCamera\(\s*me,\s*window\.matchMedia\("\(prefers-reduced-motion: reduce\)"\)\.matches,?\s*\)/,
    );
    expect(src).toMatch(/cam\?\.method === "flyTo"\) map\.flyTo\(/);
    expect(src).toMatch(/else if \(cam\) map\.jumpTo\(cam\.options\)/);
    // Only when the marker is first created, not on every later `me` update.
    const create = src.indexOf("if (!meMarkerRef.current) {");
    const elseBranch = src.indexOf("} else {", create);
    const intro = src.indexOf("introCamera(");
    expect(intro).toBeGreaterThan(create);
    expect(intro).toBeLessThan(elseBranch);
  });

  it("colours each dot's core by its id", () => {
    expect(src).toMatch(/core\.style\.color = dotColor\(peer\.id\)/);
  });

  it("ignores a tap on a busy dot", () => {
    expect(src).toMatch(/aria-disabled"\) === "true"\) return;/);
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
