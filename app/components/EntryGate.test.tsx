import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EntryGateView } from "./EntryGate";
import {
  GEO_OPTIONS,
  GATE_ERRORS,
  locationErrorKind,
  type GateStatus,
  type GateErrorKind,
} from "./entry-gate";

// The entry screen (#33). The view is props-only, so every state renders on the server; the
// stateful shell (geolocation, the double-click guard) is checked through its source, and the
// real permission prompt, focus and network in a browser.

const noop = () => {};
const render = (status: GateStatus, error: GateErrorKind | null = null) =>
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
      "function fail(kind: GateErrorKind) { busyRef.current = false; setError(kind); " +
        'setStatus("error"); }',
    );
  });

  it("keeps the geolocation options, and hands the raw fix to onReady untouched", () => {
    expect(GEO_OPTIONS).toEqual({ enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 });
    expect(flat).toContain(
      "navigator.geolocation.getCurrentPosition( " +
        '(pos) => onReady(pos.coords.latitude, pos.coords.longitude).catch(() => fail("unreachable")), ' +
        "(err) => fail(locationErrorKind(err.code)), GEO_OPTIONS, );",
    );
  });

  // #42: joining happens inside onReady. If it throws (the request fails on the network), the
  // gate must hear about it, or it stays on "Finding your location…" forever.
  it("onReady returns a promise, so a failed join reaches the gate", () => {
    expect(flat).toContain("onReady: (lat: number, lng: number) => Promise<void>;");
    // The page lets the failure through instead of swallowing it.
    const page = read("app/page.tsx");
    const start = page.indexOf("async function handleReady(lat: number, lng: number) {");
    const end = page.indexOf('if (phase === "gate")', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const handleReady = page.slice(start, end);
    expect(handleReady).toContain("await join(null, lat, lng)");
    expect(handleReady).not.toMatch(/\bcatch\b|\btry\b/);
    // Going live first would unmount the gate before the join settles, and its failure would
    // reach nobody.
    const joined = handleReady.indexOf("await join(");
    const live = handleReady.indexOf('setPhase("live")');
    expect(live).toBeGreaterThan(joined);
    expect(page).toContain("<EntryGate onReady={handleReady} />");
    // Sibling: a re-join that throws while live runs inside the poll loop's own tick, which
    // catches it (lib/poll-loop.test.ts "a failed poll keeps the loop going").
    const flatPage = page.replace(/\s+/g, " ");
    expect(flatPage).toMatch(
      /createPollLoop\( async \(\) => \{(?:(?!createPollLoop)[^])*?await rejoinIfReapedRef\.current\(data\?\.present \?\? false\); \}, /,
    );
  });

  it("a new attempt hides the previous error", () => {
    const html = render("locating", "denied");
    expect(html).toMatch(/<div[^>]*role="status"[^>]*><\/div>/);
    expect(text(html)).not.toContain(GATE_ERRORS.denied.title);
  });
});

describe("location errors", () => {
  it("maps each GeolocationPositionError code to its own kind", () => {
    expect(locationErrorKind(1)).toBe("denied");
    expect(locationErrorKind(2)).toBe("unavailable");
    expect(locationErrorKind(3)).toBe("timeout");
  });

  it("gives denied, timeout, unavailable and unsupported each their own message", () => {
    const bodies = Object.values(GATE_ERRORS).map((e) => e.body);
    const titles = Object.values(GATE_ERRORS).map((e) => e.title);
    expect(new Set(bodies).size).toBe(5);
    expect(new Set(titles).size).toBe(5);
    titles.forEach((t) => expect(t.length).toBeGreaterThan(0));
    // Each message is about its own failure, not just different words.
    expect(GATE_ERRORS.timeout.title).toMatch(/too long/);
    expect(GATE_ERRORS.timeout.body).toContain(`${(GEO_OPTIONS.timeout ?? 0) / 1000} seconds`);
    expect(GATE_ERRORS.unavailable.body).toMatch(/location services/);
    expect(GATE_ERRORS.unsupported.title).toMatch(/browser/);
  });

  it("a failed join says Pulse couldn't be reached, not that the location failed (#42)", () => {
    expect(GATE_ERRORS).toHaveProperty("unreachable");
    const { title, body } = GATE_ERRORS.unreachable;
    expect(title).toMatch(/reach Pulse/);
    expect(body).toMatch(/connection/);
    expect(body).toMatch(/try again/i);
  });

  it("denied explains how to allow location in the browser", () => {
    const { body } = GATE_ERRORS.denied;
    expect(body).toMatch(/address bar/i);
    expect(body).toMatch(/Allow/);
    expect(body).toMatch(/try again/i);
  });

  it("an error shows its message in the status region and offers Try again", () => {
    for (const kind of ["denied", "timeout", "unavailable", "unreachable"] as const) {
      const html = render("error", kind);
      const region = html.match(/<div[^>]*role="status"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
      expect(text(region)).toContain(GATE_ERRORS[kind].title);
      expect(text(region)).toContain(GATE_ERRORS[kind].body);
      expect(region).not.toContain("<button");
      const b = only(html);
      expect(text(b)).toContain("Try again");
      expect(b).not.toContain('aria-disabled="true"');
    }
  });

  it("unsupported can't be retried, so it offers no Try again", () => {
    const html = render("error", "unsupported");
    expect(text(html)).toContain(GATE_ERRORS.unsupported.body);
    expect(text(button(html).join(" "))).not.toContain("Try again");
  });

  it("the status region is mounted and empty before anything goes wrong", () => {
    const html = render("idle");
    expect(html).toMatch(/<div[^>]*role="status"[^>]*><\/div>/);
  });
});
