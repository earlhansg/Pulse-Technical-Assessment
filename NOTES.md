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
| #3 | 1 | Dots of users who left never disappear from the map | fixed | `cc0f8f7`, `1d09cc6`, `c98bf79` |
| #4 | 1 | Users stay busy after a chat ends or their partner leaves | fixed | `1e27f7e` + the leave/reap fix after it |
| #5 | 1 | Partner hang-up shows "Connection failed" only after ~16 s | fixed | `30820aa` + the client fix after it |
| #6 | 1 | Declining a stray request frees a user who is mid-call | fixed | `6fb3c97` |
| #7 | 1 | Missing Mapbox token shows a broken map instead of the setup hint | fixed | this commit (hash recorded with the verification) |
| #8 | 3 | API trusts client-supplied session ids | fixed | `eb87f73` + this commit |
| #9 | 3 | API has no rate limiting or abuse controls | open | — |
| #10 | 3 | Upgrade Next.js to 16.4.6 (audit hygiene) | open | — |
| #16 | 1 | A request from someone who left leaves a stale prompt and a stuck "Connecting…" | open | — |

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
- **Dots of users who left never disappeared from the map** (#3). Broken: the heartbeat in `/api/poll` refreshed `lastSeen` on *every* presence row (`updateMany({ where: {} })`, `app/api/poll/route.ts:25`), so the stale reaper that runs right after it never found a stale row while anyone was online. A tab that died without a clean leave (crash, lost beacon, mobile tab killed) stayed on the map indefinitely. Found: by reading the poll handler, then running the real route handlers under Node with an in-memory Prisma stand-in and a controlled clock. Fixed: the heartbeat is scoped to the caller (`where: { id }`). `app/api/poll/route.test.ts` polls as one user every 1.5 s for 30 s and checks the other is reaped, and that a poll touches only the caller's row. Both failed before the fix and pass after it.
  - **New failure mode the fix exposes:** a tab that stops polling for more than `STALE_MS` but stays open (background-tab timer throttling, laptop sleep, network drop) is now reaped too, and the client only joined once, so that user kept seeing others while being invisible. The poll response now carries `present` (the heartbeat's own row count), and the client re-joins at most once per 30 s (`shouldRejoin` in `lib/presence.ts`, unit-tested). The re-join restores the **same** offset dot: `/api/join` returns the dot it stored, and the client sends it back with `restore: true`, so no new random offset is drawn and the raw location is not sent again (`app/api/join/route.test.ts`).
  - **Requests to a user who is gone** were already auto-declined by the server, but the requester saw the generic "Request declined.". The auto-decline now carries the reason `"offline"` and the UI says "They went offline.". A busy user's auto-decline is unchanged. Covered by `app/api/signal/route.test.ts`.
  - Verified: an automated run with two isolated `agent-browser` sessions (London and Paris) against the dev server.
    - Closing B with its leave call suppressed made B's dot vanish from A's map after 15 s.
    - A forged `/api/leave` for A removed it, and A was back within one poll at the identical coordinates, with the notice.
    - A second forced leave kept A off the map until about 30 s after the previous re-join, and A then returned at the same coordinates again.
    - Tapping the dot of a user who was already gone showed "They went offline.".
- **Users stayed busy after a chat ended or their partner left** (#4). Broken: `accept` marked both users `busy` (`app/api/signal/route.ts:74-78`), but only `decline` cleared it. Ending a chat (`end`) never did, and `/api/leave` and the stale reaper deleted the departed user without freeing their partner. The server stored only a boolean, so it couldn't even tell who the partner was. Each user could chat once, after which their dot stayed faded and every request to them was auto-declined. Found: by reading the busy transitions against the client's `end` paths, then replaying accept → end and accept → leave against the real route handlers. Fixed:
  - `Presence` records the partner (`partnerId`, a nullable column with a generated migration).
  - `end` frees the pair, but only rows actually partnered with each other.
  - `/api/leave` and the reaper free whoever was partnered with the departed user.
  - On the client, an `accept` that arrives after the requester stopped waiting (timeout or cancel) is answered with `end`. Otherwise that race left both users busy with the accepter stuck on "Connecting…". On the server, a late `accept` no longer overwrites the partner of a user who is already in another chat.
  - The reaper re-checks `lastSeen` when it deletes, so a user whose poll lands between the reaper's read and its delete is spared, and their partner stays busy.
  - Tests: `app/api/signal/route.test.ts` (either side ends; plain cancel; end racing accept; late accept; a stranger's `end` frees nobody), `app/api/leave/route.test.ts` and two reap cases in `app/api/poll/route.test.ts`. Each failed before the fix and passes after it. The in-memory Prisma stand-in used by the tests now honours `OR`. Before, an `OR` matched every row, so a test could pass without checking anything.
  - Needs `npx prisma db push` (or `prisma migrate deploy`) on the database before deploying.
  - Left for their own tickets: a stray `decline` still frees a mid-call user (#6), and the partner still learns of a hang-up only via ICE failure (#5).
  - Verified: an automated run with three isolated `agent-browser` sessions (London, Paris, Berlin) against the dev server, after `db push`. The busy state was read from a third user's poll.
    - A ended a chat with B: both were free at once, B saw "Stranger disconnected.", and C's request then reached B.
    - C's browser was killed mid-chat with B (no leave beacon): B was freed by the reaper within about 12 s.
    - B navigated away mid-chat with A (leave beacon): A was freed within one poll.
    - A requested C and cancelled: nobody was busy, and C's prompt went away.
    - Not reproduced live: the stale-accept race (an accept landing just after the requester gave up). It is covered by the route tests only.
    - Seen, but belonging to #5: the remaining user's screen kept showing "Connected" / "Connecting…" after the partner left, although the server had already freed them.
- **When a stranger closed their tab, the other user sat in a dead chat for ~16 s, then saw "Connection failed (network)."** (#5). Broken: closing the tab only beaconed `/api/leave` (`app/page.tsx:330`), which freed the partner (#4) but never told them. The client ignored the data channel closing (`lib/webrtc.ts:108`) and only reacted when ICE reported `failed` (`app/page.tsx:85`), which also sent no `end`. Found: by reading the leave path against the client's teardown paths, and seen live while verifying #4. Fixed, in two layers:
  - Server: `/api/leave` and the stale reaper put an `end` signal from the departed user in each partner's mailbox. The client already shows "Stranger disconnected." for it, so the partner learns within one poll (~1.5 s). This also covers a partner still on "Connecting…", where no channel is open yet, and frees a crashed tab's partner via the reaper.
  - Client: `PeerSession` reports the data channel closing (`onChannelClose`). If the connection was still `connected`, the stranger hung up and the user sees "Stranger disconnected." at once. Any other state means the network went away, and the network message is kept. Both that path and ICE `failed` now send `end`, so the pair is freed on the server even if the stranger's leave beacon was lost. Closing the tab now closes the peer first, so the stranger's channel closes without waiting for the browser.
  - Tests: `app/api/leave/route.test.ts` (the partner gets an `end`, nobody else does), `app/api/poll/route.test.ts` (a reaped user's partner gets an `end`; a user who was spared triggers none) and `lib/webrtc.test.ts` (channel close while connected, after `disconnected`/`failed`, and after our own `close()`). Each new assertion failed before the fix and passes after it. `app/page.tsx` has no test harness, so its part is checked by hand.
  - Verified: an automated run with two isolated `agent-browser` sessions (London, Paris) against the dev server.
    - A navigated away mid-chat (tab close, `pagehide`): B showed "Stranger disconnected." about 0.2 s later, with no network message. A's next request then reached B, so B was free.
    - A's browser was killed mid-chat (a crash, so no leave and no channel close): B showed "Connection failed (network)." after ~16 s. ICE failure lands just before the reaper's `end` (15 s plus up to one poll). A dead browser looks the same as a lost network, so this is expected.
    - Then checked by hand in two Chrome windows (PR #17), not yet in Firefox: closing one tab mid-chat shows "Stranger disconnected." on the other within ~2 s.
  - Left for its own ticket: a request whose sender leaves while the target is looking at "A stranger wants to connect" (#16). The server records the pair only on accept, so leave can't find the target.
- **A user in a chat could show as available, and new requests reached them** (#6). Broken: if C's request reached B just before B accepted A, it passed the server's busy check (which only runs when a request arrives). B's client then auto-declined C, as it does for any request while it isn't idle (`app/page.tsx:226`), and the server handled every `decline` by freeing **both** users it named (`app/api/signal/route.ts:102-106`). B was marked free mid-chat, so the next request to B was delivered and declined again. Found: by reading the busy transitions after #4 (which scoped `end` but deliberately left `decline` for this ticket), then replaying that order against the real route handler. Fixed: `decline` now gets the same guard as `end`. It only frees two users who are each other's partner, so a decline between someone in a chat and a third person frees nobody. A decline sent before any accept frees nobody either, because nobody is busy yet. No client or schema change.
  - Tests: `app/api/signal/route.test.ts` replays the issue's order (B stays busy with A, and D's request is auto-declined) and checks that a decline in either direction between B (mid-call) and C frees nobody. All three failed before the fix and pass after it. The existing test where two partners decline each other still frees both.
  - Left for #8: a forged `decline` or `end` between two real partners still frees them, because the API can't tell who is calling.
  - Verified by hand in three isolated browser windows (regression smoke): declining a request, accepting and chatting, a third user's request to someone mid-chat being auto-declined while they stay faded on the map, and ending the chat freeing both users all work as before. The race itself (a decline sent after accepting someone else) is covered by the route tests only; it has not been reproduced live yet.
- **Without a Mapbox token the map just stayed blank, instead of saying how to fix it** (#7). Broken: `WorldMap.tsx:8` fell back to a hard-coded `pk.` token (`?? "…"`) when `NEXT_PUBLIC_MAPBOX_TOKEN` was unset, so the token was never empty. The map was built with a token Mapbox rejects, and the existing "Set `NEXT_PUBLIC_MAPBOX_TOKEN`" hint could never render. The fallback was a fake demo token (its signature is all `A`s), not a leaked real one. Found: by reading the component during onboarding. Fixed: no fallback. A missing, empty or whitespace-only token counts as missing, so the setup hint shows and the map never starts (the existing guard skips the Mapbox init). `.env.example` now ships an empty token with a comment, so copying it without editing also shows the hint instead of a broken map.
  - Tests: `app/components/WorldMap.test.tsx` renders the map on the server with no token, an empty one and a whitespace-only one, and expects the hint. It also checks that a set token hides the hint, and scans `app/` and `lib/` for a hard-coded token. The missing, whitespace-only and source-scan cases failed before the fix and pass after it. A server render runs no effects, so "no Mapbox request" rests on the unchanged early return in the init effect, plus the manual check.

## Phase 2 — Make it good

<!-- What changed in the UI/UX and the thinking behind it. -->

## Phase 3 — Make it secure

| Rank | Issue | Severity | Status |
|:--|:--|:--|:--|
| 1 | Client-supplied session ids are trusted: anyone can read another user's mailbox, forge signals, move or kick them (#8) | High | fixed |
| 2 | No rate limiting or abuse controls: mailbox spam, fake dots (#9) | Medium | open |
| 3 | `next@16.2.7` audit advisories; no exploit path in Pulse shown, so treated as hygiene (#10) | Medium | open |

<!-- For each fixed item: what was done, and what is left and why. -->

- **Anyone who knew a user's id could act as them** (#8, ranked 1: it is the root of every other abuse). Broken: the session id was a `crypto.randomUUID()` the client picked (`app/page.tsx:27`), sent in every body and query, and `/api/poll` handed every user's id to everyone (`peers[].id`). Every route trusted the id it was given. Found: reading the routes, then running six abuses against the real route handlers with the in-memory Prisma stand-in: list everyone's id, drain a victim's mailbox (SDP/ICE included), forge a signal "from" them, move their dot, kick them off the map, and flip busy flags without being in the chat. All six reproduced. Fixed, in two steps:
  - **Server-issued sessions.** `/api/join` now creates the session. It returns a random 256-bit token once, and stores only its SHA-256 (`Presence.tokenHash`, generated migration). Every route works out the caller from that token (`Authorization: Bearer`, or the leave beacon's body, since a beacon can't set headers) and ignores any id in the request. `Presence.id` is now a public handle the server generates, which peers see on the map and which grants nothing. The server sets `fromId` on every signal. A join without a live token always gets a new session, so joining "as" someone can't touch their dot.
  - A reaped tab's token dies with its row, so its next poll gets 401 and the client re-joins. It keeps the dot it had (`restore: true`), so the #3 rule still holds: a re-join never draws a new offset.
  - Tests: `lib/session.test.ts`, plus each abuse case as a regression test in `app/api/{poll,join,leave,signal}/route.test.ts`. Each failed before the fix and passes after it. The existing route tests now call as a user through a token (`lib/testing/tokens.ts`) instead of naming an id. One existing expectation changed meaning: a reaped caller now gets 401 instead of `present: false`.
  - **Signals only between connected users.** Even with server-set senders, any joined user could still send `end`, `decline`, `accept` or WebRTC signaling to anyone. The server only remembered active chats (`partnerId`), and a request left no trace once it was delivered. `Presence.pendingTo` now records who each user has a request out to. `/api/signal` accepts `accept` only from the user who was asked, `offer`/`answer`/`ice` only between partners, and `decline`/`end` only along a pending request or a chat. Anything else gets 403 and writes nothing. Each allowance is a path the client really takes: the requester's cancel and 30 s timeout, the #6 auto-decline, and the `end` that answers a late accept. An accept that arrives after the requester gave up is now refused outright, so the accepter is never marked busy. Their client shows "They stopped waiting." if the requester's `end` hasn't already closed the prompt. Accepting someone also voids your own earlier request, in case its cancel was lost. A request refused because your session is gone (between a reap and the re-join) says so at once instead of waiting 30 s.
  - Tests: `app/api/signal/route.test.ts` checks the full request → accept → offer/answer/ice → end flow, decline and cancel, a stranger's every signal type into someone else's chat, a stranger pairing two idle users, and a one-sided pair (from a late accept) that can end but not inject signaling. The abuse cases failed before the fix and pass after it. A mutation check of each rule turns at least one test red.
  - Needs `npx prisma db push` (or `prisma migrate deploy`) before deploying: two generated migrations, `tokenHash` and `pendingTo`.
  - Verified: an automated run with two isolated `agent-browser` sessions (London, Paris) against the dev server, after `db push`.
    - Requests carried no id: poll was a bare `GET /api/poll` with the token in a header, and a peer entry held only the handle, the offset dot (about 1 km from Paris) and `busy`.
    - Forged calls using B's real handle, from outside the app, were all refused: `poll?id=`, the handle as a bearer token, `leave {id}`, and a `signal` claiming `fromId` → 401/400. `join {id}` only created a separate new dot, and B stayed put.
    - Request → accept → chat both ways → video both ways → end, with every signal accepted. Cancel cleared B's prompt, decline showed "Request declined.", and the 30 s timeout showed "No answer." and cleared B's prompt.
    - A late accept after a cancel (B's polling blocked so it never saw the cancel) was refused with 403, B showed "They stopped waiting.", and nobody stayed busy.
    - B closing its tab mid-chat (`pagehide`, beacon with the token in its body): A saw "Stranger disconnected." and B's dot left within ~3.5 s, not the reaper's 15 s.
    - A's polling blocked for 20 s: A was reaped, came back with the notice under a new handle at the identical coordinates, and then connected to B normally.
 and send requests (rate limits are #9). A request whose sender leaves still leaves a stale prompt (#16), which `pendingTo` now makes easy to fix.

## Phase 4 — Make it better

<!-- What I built, why, and what I'd do next with more time. -->

## Key decisions

- Added **vitest** (`npm test`) as the first test runner, so Phase 1 fixes ship with a test that fails before the fix. Pinned to v4: vitest 5 needs `@types/node` ≥ 22 and the starter pins `^20`.
- Route handlers are tested against a small in-memory Prisma stand-in (`lib/testing/fake-prisma.ts`) that models only the queries the routes make. No test touches a real database, and the vitest config sets an unroutable `DATABASE_URL` so a missed mock fails fast.
- **A reaped client re-joins automatically with the dot it already had** (#3). Every join picks a fresh random 1–3 km offset, and right now anyone can forge `/api/leave` for any id (#8). If a re-join drew a new offset, an attacker could kick a user every 30 s and average the dots: roughly 200 m of error after an hour, tens of metres after a day (found by the security review of this fix). Restoring the stored dot gives them nothing new to average. `restore` adds no new power, since a client can already put its dot anywhere. A 30 s cap still stops a client that keeps being kicked from hammering `/api/join`. #8 removes the forged leave itself.
- **The server records who each busy user is talking to** (#4), rather than relying on the surviving client to notice its partner is gone and free itself. That client-only approach needed no schema change, but would have left the partner busy for ~16 s (until ICE fails) and depended on #5. With `partnerId`, every way a chat can end (end, leave, reap) frees exactly the right two rows, and `end` only frees users who are actually partnered with each other, so a stray or late `end` can't free a third party's call. `busy` stays as the flag the map reads. Every write sets both fields, so `busy` is true exactly when `partnerId` is set.
- **A hang-up is announced by the server and detected by the browser** (#5). The server `end` written on leave and reap is the reliable path: it works whatever state the chat is in. The data-channel close is the fast path (under a second). To tell a hang-up from a network failure when the channel closes, the browser looks at the connection state. A stranger who hung up leaves it `connected`, while a lost network shows `disconnected` (~6 s) well before the channel times out. Residual risk: if a network failure ever closed the channel while the state still read `connected`, the message would say "Stranger disconnected." instead of the network one.

- **The session secret is a bearer token held in the tab's memory, not an HttpOnly cookie** (#8). A cookie is shared by every tab in a browser profile, so two tabs would collapse into one user fighting over one row and one mailbox. Today each tab is its own anonymous user, and a reload starts a new one, which fits "nothing persists". The trade-off: script running in the page could read the token. Pulse renders no HTML from users (React escapes chat text, the map markers are built without `innerHTML`), so that needs an XSS bug first. A random token with a hash in the database, rather than a signed token, needs no new secret on Vercel.

## Assumptions

- Only findings reproduced against the real code are tracked as bugs or vulnerabilities. Suspicions that weren't reproduced are listed as open questions, never as confirmed issues.
- Video-call flows (camera/mic) were not covered by the automated harness. They are checked manually with two browsers.
- Chat text length is not capped yet (#2 kept to its acceptance criteria). A very long message would fail to send and a stranger could send a large frame. Left for the Phase 3 review.
- Suspected but **not** reproduced, so not ticketed: recovering a user's real location by averaging dot offsets across sessions (sessions can't be linked), and call hijack through a forged SDP offer (forging signals is proven in #8, this impact was not).
