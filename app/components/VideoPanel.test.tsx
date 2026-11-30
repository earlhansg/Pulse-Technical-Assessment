import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import VideoPanel, { setTrackKind } from "./VideoPanel";

// Mute and camera-off flip `enabled` on the local tracks (#34). PeerSession sends those same
// track objects, so the stranger gets silence or a black frame with no renegotiation. Handlers
// don't run under renderToStaticMarkup, so the toggle logic is the exported `setTrackKind` and
// the source proves the buttons call it.

type FakeTrack = { kind: "audio" | "video"; enabled: boolean };
const fakeStream = (audio = true, video = true) => {
  const tracks: FakeTrack[] = [
    { kind: "audio", enabled: audio },
    { kind: "video", enabled: video },
  ];
  return {
    tracks,
    stream: {
      getTracks: () => tracks,
      getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
      getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    } as unknown as MediaStream,
  };
};
const render = (localStream: MediaStream | null, remoteStream: MediaStream | null = null) =>
  renderToStaticMarkup(
    createElement(VideoPanel, { localStream, remoteStream, onEnd: () => {} }),
  );
const source = readFileSync(join(process.cwd(), "app/components/VideoPanel.tsx"), "utf8");
const button = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}(?:(?!</button>).)*</button>`))?.[0];

describe("VideoPanel controls", () => {
  it("shows Mute and Camera off as toggle buttons, not pressed at the start of a call", () => {
    const html = render(fakeStream().stream);
    for (const label of ["Mute", "Camera off"]) {
      const b = button(html, label);
      expect(b, label).toBeTruthy();
      expect(b).toContain('type="button"');
      expect(b).toContain('aria-pressed="false"');
    }
  });

  it("starts pressed when the tracks are already disabled", () => {
    const html = render(fakeStream(false, false).stream);
    expect(button(html, "Mute")).toContain('aria-pressed="true"');
    expect(button(html, "Camera off")).toContain('aria-pressed="true"');
    expect(html).toContain("Camera is off");
  });

  it("disables a toggle when the stream has no track of that kind", () => {
    const html = render(null);
    expect(button(html, "Mute")).toMatch(/\sdisabled=""/);
    expect(button(html, "Camera off")).toMatch(/\sdisabled=""/);
  });

  it("wires the buttons to setTrackKind and End video to onEnd", () => {
    expect(source).toMatch(/setTrackKind\(localStream, "audio"/);
    expect(source).toMatch(/setTrackKind\(localStream, "video"/);
    expect(source).toContain("onClick={toggleMute}");
    expect(source).toContain("onClick={toggleCamera}");
    expect(source).toContain("onClick={onEnd}");
    expect(button(render(fakeStream().stream), "End video")).toBeTruthy();
  });
});

describe("VideoPanel preview", () => {
  it("mirrors the local preview only (CSS, so the sent stream is not mirrored)", () => {
    const videos = render(fakeStream().stream).match(/<video[^>]*>/g) ?? [];
    expect(videos).toHaveLength(2);
    const [remote, local] = videos;
    expect(local).toContain("muted");
    expect(local).toContain("-scale-x-100");
    expect(remote).not.toContain("-scale-x-100");
  });

  it("shows Connecting video… with the preview already there before the remote stream", () => {
    const html = render(fakeStream().stream, null);
    expect(html).toMatch(/role="status"[^>]*>Connecting video…/);
    expect(html.match(/<video/g)).toHaveLength(2);
    expect(html).not.toContain("Camera is off");
  });

  it("hides Connecting video… once the remote stream arrives", () => {
    expect(render(fakeStream().stream, fakeStream().stream)).not.toContain("Connecting video…");
  });
});

describe("VideoPanel layout", () => {
  // #49: the video area is a flex item, so without min-h-0 it can't shrink below the remote
  // video's 4:3 height at full width. On a landscape window that pushed the call controls and
  // the preview below the screen. No layout engine runs here, so check the classes directly.
  it("lets the video area shrink so the controls bar stays on screen", () => {
    const html = render(fakeStream().stream, fakeStream().stream);
    const panel = html.match(/<div data-video-panel[^>]*class="([^"]*)"[^>]*>\s*<div class="([^"]*)"/);
    expect(panel?.[1].split(" ")).toEqual(expect.arrayContaining(["flex", "flex-col"]));
    expect(panel?.[2].split(" ")).toEqual(expect.arrayContaining(["flex-1", "min-h-0"]));
  });
});

describe("setTrackKind", () => {
  it("flips only the tracks of the given kind and leaves the stream otherwise alone", () => {
    const { stream, tracks } = fakeStream();
    setTrackKind(stream, "audio", false);
    expect(tracks).toEqual([
      { kind: "audio", enabled: false },
      { kind: "video", enabled: true },
    ]);
    setTrackKind(stream, "video", false);
    setTrackKind(stream, "audio", true);
    expect(tracks).toEqual([
      { kind: "audio", enabled: true },
      { kind: "video", enabled: false },
    ]);
  });

  it("is a no-op without a stream", () => {
    expect(() => setTrackKind(null, "video", false)).not.toThrow();
  });
});
