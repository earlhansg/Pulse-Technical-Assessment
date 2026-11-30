import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EntryGateView } from "./EntryGate";
import {
  GEO_OPTIONS,
  LOCATION_ERRORS,
  locationErrorKind,
  type GateStatus,
  type LocationErrorKind,
} from "./entry-gate";

// The entry screen (#33). The view is props-only, so every state renders on the server; the
// stateful shell (geolocation, the double-click guard) is checked through its source, and the
// real permission prompt, focus and network in a browser.

const noop = () => {};
const render = (status: GateStatus, error: LocationErrorKind | null = null) =>
  renderToStaticMarkup(createElement(EntryGateView, { status, error, onEnter: noop }));
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const source = read("app/components/EntryGate.tsx");
const helper = read("app/components/entry-gate.ts");
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

// The one main button: Enter Pulse, its progress state, or Try again.
const button = (html: string): string[] => html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
const only = (html: string) => {
  const b = button(html);
  expect(b).toHaveLength(1);
  return b[0] ?? "";
};

describe("entry screen content", () => {
  it("shows the name, a one-line pitch, three trust points and Enter Pulse", () => {
    const html = render("idle");
    expect(html).toMatch(/<h1[^>]*>Pulse<\/h1>/);
    const points = html.match(/<li\b/g) ?? [];
    expect(points).toHaveLength(3);
    const t = text(html);
    expect(t).toMatch(/anonymous/i);
    expect(t).toMatch(/1–3\s*km/);
    expect(t).toMatch(/peer-to-peer/i);
    expect(t).toMatch(/video/i);
    expect(button(html)).toHaveLength(1);
    expect(text(only(html))).toContain("Enter Pulse");
  });

  it("has a decorative backdrop hidden from assistive tech, and no Mapbox at the gate", () => {
    const html = render("idle");
    expect(html).toMatch(/<div[^>]*class="[^"]*entry-backdrop[^"]*"[^>]*aria-hidden="true"|<div[^>]*aria-hidden="true"[^>]*class="[^"]*entry-backdrop/);
    expect(source).not.toMatch(/mapbox|WorldMap/i);
    expect(helper).not.toMatch(/mapbox/i);
    // page.tsx imports WorldMap statically, so Mapbox stays off the gate only because WorldMap
    // loads mapbox-gl inside its effects (it mounts after Enter). A value import at the top would
    // load it on the gate. The network side (no api.mapbox.com request) is checked in a browser.
    const map = read("app/components/WorldMap.tsx");
    expect(map).not.toMatch(/^import (?!type\b)[^;]*from "mapbox-gl";/m);
    expect(map).toContain('await import("mapbox-gl")');
  });
});

describe("locating", () => {
  it("shows progress on the same button, which stays focusable but refuses clicks", () => {
    const html = render("locating");
    const b = only(html);
    expect(b).toContain('aria-disabled="true"');
    expect(b).toContain('aria-busy="true"');
    expect(b).not.toMatch(/\sdisabled=""/);
    expect(text(b)).toMatch(/Finding your location/);
  });

  it("the button calls the shell's enter, in every state", () => {
    // Server markup drops handlers, so the wiring is read from the source.
    expect(source).toMatch(/<button\s[^>]*onClick=\{onEnter\}/);
    expect(source).toContain("<EntryGateView status={status} error={error} onEnter={enter} />");
  });

  // The shell is the path that reads the raw location (a privacy trigger), so its two functions
  // are pinned whole, in order: guard first, ref set before the request, options passed, raw fix
  // handed to onReady untouched, and every failure releasing the guard and showing the error.
  const flat = source.replace(/\s+/g, " ");

  it("the shell ignores a second Enter while a request is in flight", () => {
    // A ref, not only state: two clicks in one frame both see the old state.
    expect(flat).toContain(
      'function enter() { if (busyRef.current) return; if (!("geolocation" in navigator)) { ' +
        'fail("unsupported"); return; } busyRef.current = true; setError(null); ' +
        'setStatus("locating"); navigator.geolocation.getCurrentPosition( ',
    );
    expect(flat).toContain(
      "function fail(kind: LocationErrorKind) { busyRef.current = false; setError(kind); " +
        'setStatus("error"); }',
    );
  });

  it("keeps the geolocation options and the success path as they were", () => {
    expect(GEO_OPTIONS).toEqual({ enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 });
    expect(flat).toContain(
      "navigator.geolocation.getCurrentPosition( " +
        "(pos) => onReady(pos.coords.latitude, pos.coords.longitude), " +
        "(err) => fail(locationErrorKind(err.code)), GEO_OPTIONS, );",
    );
  });

  it("a new attempt hides the previous error", () => {
    const html = render("locating", "denied");
    expect(html).toMatch(/<div[^>]*role="status"[^>]*><\/div>/);
    expect(text(html)).not.toContain(LOCATION_ERRORS.denied.title);
  });
});

describe("location errors", () => {
  it("maps each GeolocationPositionError code to its own kind", () => {
    expect(locationErrorKind(1)).toBe("denied");
    expect(locationErrorKind(2)).toBe("unavailable");
    expect(locationErrorKind(3)).toBe("timeout");
  });

  it("gives denied, timeout, unavailable and unsupported each their own message", () => {
    const bodies = Object.values(LOCATION_ERRORS).map((e) => e.body);
    const titles = Object.values(LOCATION_ERRORS).map((e) => e.title);
    expect(new Set(bodies).size).toBe(4);
    expect(new Set(titles).size).toBe(4);
    titles.forEach((t) => expect(t.length).toBeGreaterThan(0));
    // Each message is about its own failure, not just different words.
    expect(LOCATION_ERRORS.timeout.title).toMatch(/too long/);
    expect(LOCATION_ERRORS.timeout.body).toContain(`${(GEO_OPTIONS.timeout ?? 0) / 1000} seconds`);
    expect(LOCATION_ERRORS.unavailable.body).toMatch(/location services/);
    expect(LOCATION_ERRORS.unsupported.title).toMatch(/browser/);
  });

  it("denied explains how to allow location in the browser", () => {
    const { body } = LOCATION_ERRORS.denied;
    expect(body).toMatch(/address bar/i);
    expect(body).toMatch(/Allow/);
    expect(body).toMatch(/try again/i);
  });

  it("an error shows its message in the status region and offers Try again", () => {
    for (const kind of ["denied", "timeout", "unavailable"] as const) {
      const html = render("error", kind);
      const region = html.match(/<div[^>]*role="status"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
      expect(text(region)).toContain(LOCATION_ERRORS[kind].title);
      expect(text(region)).toContain(LOCATION_ERRORS[kind].body);
      expect(region).not.toContain("<button");
      const b = only(html);
      expect(text(b)).toContain("Try again");
      expect(b).not.toContain('aria-disabled="true"');
    }
  });

  it("unsupported can't be retried, so it offers no Try again", () => {
    const html = render("error", "unsupported");
    expect(text(html)).toContain(LOCATION_ERRORS.unsupported.body);
    expect(text(button(html).join(" "))).not.toContain("Try again");
  });

  it("the status region is mounted and empty before anything goes wrong", () => {
    const html = render("idle");
    expect(html).toMatch(/<div[^>]*role="status"[^>]*><\/div>/);
  });
});
