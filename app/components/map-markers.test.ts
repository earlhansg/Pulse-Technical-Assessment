import { describe, expect, it } from "vitest";
import { GLOBE_FOG, WORLD_VIEW, applyPeerState, introCamera, peerMarkerState } from "./map-markers";

// A stand-in for the marker button and its core: just the bits applyPeerState touches.
function stubMarker() {
  const attrs: Record<string, string> = {};
  const classes = new Set<string>();
  const el = {
    title: "",
    setAttribute: (n: string, v: string) => void (attrs[n] = v),
    firstElementChild: {
      classList: {
        toggle: (n: string, force: boolean) => (force ? classes.add(n) : classes.delete(n)),
      },
    },
  };
  return { el, attrs, classes };
}

describe("applyPeerState", () => {
  it("marks a busy dot disabled, labelled and hollow, then frees it in place", () => {
    const { el, attrs, classes } = stubMarker();
    applyPeerState(el, true);
    expect(attrs).toEqual({ "aria-label": "Stranger is busy", "aria-disabled": "true" });
    expect(el.title).toBe("Stranger is busy");
    expect(classes.has("is-busy")).toBe(true);

    applyPeerState(el, false);
    expect(attrs).toEqual({ "aria-label": "Connect with a stranger", "aria-disabled": "false" });
    expect(el.title).toBe("Connect with a stranger");
    expect(classes.has("is-busy")).toBe(false);
  });
});

describe("peerMarkerState", () => {
  it("labels a free peer as connectable", () => {
    expect(peerMarkerState(false)).toEqual({
      label: "Connect with a stranger",
      disabled: false,
      busy: false,
    });
  });

  it("labels a busy peer and disables it", () => {
    expect(peerMarkerState(true)).toEqual({
      label: "Stranger is busy",
      disabled: true,
      busy: true,
    });
  });
});

describe("introCamera", () => {
  const me = { lat: 48.8566, lng: 2.3522 };

  it("flies to the user's own position", () => {
    const cam = introCamera(me, false);
    expect(cam?.method).toBe("flyTo");
    expect(cam?.options.center).toEqual([me.lng, me.lat]);
    // Closer than the world view it starts from, or there is nothing to land on.
    expect(cam?.options.zoom).toBeGreaterThan(WORLD_VIEW.zoom);
  });

  it("jumps instead of flying under reduced motion", () => {
    const cam = introCamera(me, true);
    expect(cam?.method).toBe("jumpTo");
    expect(cam?.options.center).toEqual([me.lng, me.lat]);
    expect(cam?.options.zoom).toBe(introCamera(me, false)?.options.zoom);
  });

  it("stays on the world view without a position", () => {
    expect(introCamera(null, false)).toBeNull();
  });
});

describe("globe atmosphere", () => {
  it("sets a space colour and a horizon blend", () => {
    expect(GLOBE_FOG["space-color"]).toBeTruthy();
    expect(GLOBE_FOG["horizon-blend"]).toBeGreaterThan(0);
  });

  it("starts low enough to show the whole globe", () => {
    expect(WORLD_VIEW.zoom).toBeLessThan(2);
  });
});
