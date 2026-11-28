# Pulse — Notes

| | |
|:--|:--|
| Repository | https://github.com/earlhansg/Pulse-Technical-Assessment |
| Live deployment | _TBD — Vercel URL_ |
| Base commit | `d098fe4` (provided starter) |

Kept up to date as each ticket is closed. Bullets are short on purpose.

## Progress

| Ticket | Phase | Summary | Status | Commit |
|:--|:--|:--|:--|:--|
| #1 | 1 | Two users can never connect: queued ICE candidates are dropped | fixed | `f11a378` |
| #2 | 1 | Chat messages never reach the other person | fixed | `6527f95` |
| #3 | 1 | Dots of users who left never disappear from the map | open | — |
| #4 | 1 | Users stay busy after a chat ends or their partner leaves | open | — |
| #5 | 1 | Partner hang-up shows "Connection failed" only after ~16 s | open | — |
| #6 | 1 | Declining a stray request frees a user who is mid-call | open | — |
| #7 | 1 | Missing Mapbox token shows a broken map instead of the setup hint | open | — |
| #8 | 3 | API trusts client-supplied session ids | open | — |
| #9 | 3 | API has no rate limiting or abuse controls | open | — |
| #10 | 3 | Upgrade Next.js to 16.4.6 (audit hygiene) | open | — |

## Phase 1 — Make it run

**How bugs were found:** read the whole client/server flow, then reproduced each suspect against the real code: the API route handlers under Node with an in-memory Prisma stand-in and a controlled clock, and two real `PeerSession`s in Chrome talking through a simulated 1.5 s polling mailbox. Each fix gets a one-line control (the same harness with only the fix applied).

<!-- One entry per fixed bug:
- **<bug, in user terms>** (#N) — broken: <root cause, file:line> · found: <how> · fixed: <what changed>
-->

- **Two users could never connect; chat stayed on "Connecting…"** (#1). Broken: `PeerSession.handleSignal` flushed queued ICE candidates *before* `setRemoteDescription` (`lib/webrtc.ts:110`). A poll batch carries the description and its candidates together, and `page.tsx` dispatches them without awaiting, so every candidate was queued after that flush and never added. Neither side got a remote candidate and ICE never started. Found: by reading the code, then reproducing it with two real `PeerSession`s in Chrome. Fixed: the queue is flushed right after `setRemoteDescription`. `lib/webrtc.test.ts` uses a fake `RTCPeerConnection` that rejects candidates until a remote description exists, and covers the answerer, the initiator and renegotiation. It failed before the fix and passes after it.
  - Verified: an automated run with two isolated `agent-browser` sessions in different locations, using Chrome's fake camera. Both sides showed "Connected" about 6 s after Accept, and video worked both ways, including ending it and starting it again. A control run with the old `lib/webrtc.ts` stayed on "Connecting…" for over 20 s.
  - **Manual testing not done yet.** The full manual checklist in two browsers has not been run for this fix, because I hit other open Phase 1 bugs while testing: dots of closed sessions stay on the map (#3), and chat text is not delivered (#2). The checklist will be run once those are fixed.
- **Chat messages never reached the other person** (#2). Broken: the sender and receiver disagreed on the data-channel message tag. `sendChat` sent `{ t: "msg" }` (`lib/webrtc.ts:135`), but the receiver only accepted `t === "chat"` and silently dropped everything else, so your own panel showed the message and the stranger's never did. Found: by reading send against receive, then confirmed in Chrome (a raw `{"t":"chat"}` frame was delivered, `sendChat()` was not). Fixed: the wire format is now defined once in `lib/webrtc.ts` (`PeerMessage`, `encodePeerMessage`, `decodePeerMessage`), and every send and the single receive handler go through it, so a wrong tag is a type error and a failing test instead of a silent drop. The decoder also checks video controls against one allow-list (`PEER_CONTROLS`) instead of trusting any string from the stranger. `lib/webrtc.test.ts` sends chat both ways and every video control through fake channels, and checks that malformed frames never reach the UI. The chat test failed before the fix and passes after it.
  - Verified: an automated run with two isolated `agent-browser` sessions (London and Paris) using Chrome's fake camera. Chat went both ways, including emoji, and video request, accept and end still worked over the same channel. Then checked by hand in two browsers: chat works both ways.

## Phase 2 — Make it good

<!-- What changed in the UI/UX and the thinking behind it. -->

## Phase 3 — Make it secure

| Rank | Issue | Severity | Status |
|:--|:--|:--|:--|
| 1 | Client-supplied session ids are trusted: anyone can read another user's mailbox, forge signals, move or kick them (#8) | High | open |
| 2 | No rate limiting or abuse controls: mailbox spam, fake dots (#9) | Medium | open |
| 3 | `next@16.2.7` audit advisories; no exploit path in Pulse shown, so treated as hygiene (#10) | Medium | open |

<!-- For each fixed item: what was done, and what is left and why. -->

## Phase 4 — Make it better

<!-- What I built, why, and what I'd do next with more time. -->

## Key decisions

- Added **vitest** (`npm test`) as the first test runner, so Phase 1 fixes ship with a test that fails before the fix. Pinned to v4: vitest 5 needs `@types/node` ≥ 22 and the starter pins `^20`.

## Assumptions

- Only findings reproduced against the real code are tracked as bugs or vulnerabilities. Suspicions that weren't reproduced are listed as open questions, never as confirmed issues.
- Video-call flows (camera/mic) were not covered by the automated harness. They are checked manually with two browsers.
- Chat text length is not capped yet (#2 kept to its acceptance criteria). A very long message would fail to send and a stranger could send a large frame. Left for the Phase 3 review.
- Suspected but **not** reproduced, so not ticketed: recovering a user's real location by averaging dot offsets across sessions (sessions can't be linked), and call hijack through a forged SDP offer (forging signals is proven in #8, this impact was not).
