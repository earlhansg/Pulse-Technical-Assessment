// Pure pieces of the map's look and behaviour, kept out of WorldMap.tsx so they can be tested
// without a browser or WebGL (and without importing mapbox-gl).
import type { FogSpecification } from "mapbox-gl";

type LngLat = [number, number];

// Where the map opens: low enough that the whole globe and its atmosphere are on screen.
export const WORLD_VIEW: { center: LngLat; zoom: number } = { center: [0, 20], zoom: 1.4 };

// Close enough to recognise your own region, far enough to still see neighbours' dots.
const ARRIVAL_ZOOM = 3;

// A dark space with a faint cool rim, matching the dark-v11 land and water.
export const GLOBE_FOG = {
  color: "rgb(28, 30, 38)",
  "high-color": "rgb(36, 74, 140)",
  "horizon-blend": 0.04,
  "space-color": "rgb(8, 9, 14)",
  "star-intensity": 0.25,
} satisfies FogSpecification;

// One stable hue per peer id. The map legend (MapChrome) uses it too, so its swatches are real dots.
export function dotColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return `hsl(${Math.abs(hash) % 360}, 70%, 60%)`;
}

export type PeerMarkerState = { label: string; disabled: boolean; busy: boolean };

export function peerMarkerState(busy: boolean): PeerMarkerState {
  return busy
    ? { label: "Stranger is busy", disabled: true, busy: true }
    : { label: "Connect with a stranger", disabled: false, busy: false };
}

// The parts of a peer's marker element that state touches: the button and its inner core. Typed
// structurally so a test can pass a stub instead of a real DOM node.
type PeerMarkerElement = {
  title: string;
  setAttribute(name: string, value: string): void;
  firstElementChild: { classList: { toggle(name: string, force: boolean): unknown } } | null;
};

// A marker's root element belongs to Mapbox: it positions it with `transform` and, on a globe,
// rewrites its `opacity` and `pointer-events` every frame to hide dots behind the horizon. So the
// look lives on the inner core (`.pulse-dot-core`), and state goes on attributes and classes.
export function applyPeerState(el: PeerMarkerElement, busy: boolean) {
  const s = peerMarkerState(busy);
  el.setAttribute("aria-label", s.label);
  el.setAttribute("aria-disabled", String(s.disabled));
  el.title = s.label;
  el.firstElementChild?.classList.toggle("is-busy", s.busy);
}

export type IntroCamera = {
  method: "flyTo" | "jumpTo";
  options: { center: LngLat; zoom: number };
};

// The move from the world view to the user's own spot once the map is ready. A jump under
// reduced motion: the same place, without the flight.
export function introCamera(
  me: { lat: number; lng: number } | null,
  reducedMotion: boolean,
): IntroCamera | null {
  if (!me) return null;
  return {
    method: reducedMotion ? "jumpTo" : "flyTo",
    options: { center: [me.lng, me.lat], zoom: ARRIVAL_ZOOM },
  };
}
