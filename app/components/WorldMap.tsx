"use client";

import { useEffect, useRef, useState } from "react";
import "mapbox-gl/dist/mapbox-gl.css";
import type { Map as MapboxMap, Marker } from "mapbox-gl";
import type { PeerDot } from "@/lib/types";
import { GLOBE_FOG, WORLD_VIEW, applyPeerState, introCamera } from "./map-markers";

// Inlined at build time. No fallback: without a real token the map can't load, so a missing or
// blank one must reach the setup hint below and skip the Mapbox init entirely.
const TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN?.trim() || undefined;

function dotColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return `hsl(${Math.abs(hash) % 360}, 70%, 60%)`;
}

export default function WorldMap({
  peers,
  me,
  onPeerClick,
  canConnect,
}: {
  peers: PeerDot[];
  me: { lat: number; lng: number } | null;
  onPeerClick: (id: string) => void;
  canConnect: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapboxMap | null>(null);
  const markersRef = useRef<Map<string, Marker>>(new Map());
  const meMarkerRef = useRef<Marker | null>(null);
  const [ready, setReady] = useState(false);

  // Marker click handlers are bound once, so read the live click handler +
  // connectability through refs (synced in an effect, never during render).
  const onPeerClickRef = useRef(onPeerClick);
  const canConnectRef = useRef(canConnect);
  useEffect(() => {
    onPeerClickRef.current = onPeerClick;
    canConnectRef.current = canConnect;
  });

  // Initialise the map once.
  useEffect(() => {
    if (!TOKEN || !containerRef.current) return;
    let cancelled = false;
    const markers = markersRef.current;

    (async () => {
      const mapboxgl = (await import("mapbox-gl")).default;
      if (cancelled || !containerRef.current) return;
      mapboxgl.accessToken = TOKEN;
      const map = new mapboxgl.Map({
        container: containerRef.current,
        style: "mapbox://styles/mapbox/dark-v11",
        // Open on the whole globe; the "me" effect then flies to the user once the map is ready.
        center: WORLD_VIEW.center,
        zoom: WORLD_VIEW.zoom,
        projection: "globe",
        attributionControl: true,
      });
      // Fog is part of the style, so a style (re)load resets it: set it on every style.load.
      map.on("style.load", () => map.setFog(GLOBE_FOG));
      map.on("load", () => {
        if (!cancelled) setReady(true);
      });
      mapRef.current = map;
    })();

    return () => {
      cancelled = true;
      markers.forEach((m) => m.remove());
      markers.clear();
      meMarkerRef.current?.remove();
      meMarkerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
      setReady(false);
    };
  }, []);

  // Show / move the user's own "you are here" marker, and fly to it the first time.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !me) return;
    let cancelled = false;

    (async () => {
      const mapboxgl = (await import("mapbox-gl")).default;
      if (cancelled) return;
      if (!meMarkerRef.current) {
        const el = document.createElement("div");
        el.className = "pulse-me";
        el.setAttribute("role", "img");
        el.setAttribute("aria-label", "You are here");
        el.title = "You are here";
        const core = document.createElement("span");
        core.className = "pulse-me-core";
        const label = document.createElement("span");
        label.className = "pulse-me-label";
        label.textContent = "You";
        el.append(core, label);
        // Default centre anchor: the core dot sits on the coordinate; the label hangs above it.
        meMarkerRef.current = new mapboxgl.Marker({ element: el })
          .setLngLat([me.lng, me.lat])
          .addTo(map);

        const cam = introCamera(
          me,
          window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        );
        if (cam?.method === "flyTo") map.flyTo({ ...cam.options, duration: 2500 });
        else if (cam) map.jumpTo(cam.options);
      } else {
        meMarkerRef.current.setLngLat([me.lng, me.lat]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [me, ready]);

  // Reconcile markers whenever the peer list changes (or the map becomes ready).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    let cancelled = false;

    (async () => {
      const mapboxgl = (await import("mapbox-gl")).default;
      if (cancelled) return;
      const markers = markersRef.current;
      const seen = new Set<string>();

      for (const peer of peers) {
        seen.add(peer.id);
        let marker = markers.get(peer.id);
        if (!marker) {
          const el = document.createElement("button");
          el.type = "button";
          el.className = "pulse-dot";
          // An explicit role: Mapbox gives any marker without one role="img", which would hide
          // that this is a button from screen readers.
          el.setAttribute("role", "button");
          const core = document.createElement("span");
          core.className = "pulse-dot-core";
          // The core's background and its pulse both use currentColor: one colour per peer.
          core.style.color = dotColor(peer.id);
          el.append(core);
          el.addEventListener("click", (e) => {
            e.stopPropagation();
            // Busy is read off the element, so it is always the last poll's state.
            if (el.getAttribute("aria-disabled") === "true") return;
            if (canConnectRef.current) onPeerClickRef.current(peer.id);
          });
          applyPeerState(el, peer.busy);
          marker = new mapboxgl.Marker({ element: el })
            .setLngLat([peer.lng, peer.lat])
            .addTo(map);
          markers.set(peer.id, marker);
        } else {
          // Update in place: a re-join can move a dot, and busy flips every chat.
          marker.setLngLat([peer.lng, peer.lat]);
          applyPeerState(marker.getElement(), peer.busy);
        }
      }

      // Drop markers for peers that went offline / got filtered out.
      for (const [id, marker] of markers) {
        if (!seen.has(id)) {
          marker.remove();
          markers.delete(id);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [peers, ready]);

  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="h-full w-full bg-surface" />

      {!TOKEN && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center">
          <p className="max-w-md rounded-tile border surface-float p-4 text-sm text-fg-secondary">
            Set{" "}
            <code className="text-accent">NEXT_PUBLIC_MAPBOX_TOKEN</code> in{" "}
            <code>.env</code> to load the map.
          </p>
        </div>
      )}

      {/* Online count */}
      <div className="absolute bottom-4 left-4 rounded-pill border surface-float px-3 py-1.5 text-xs text-fg-secondary">
        {peers.length} online
      </div>
    </div>
  );
}
