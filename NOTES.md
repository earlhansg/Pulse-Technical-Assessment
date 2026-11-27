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
| _#_ | — | — | open | — |

## Phase 1 — Make it run

**How bugs were found:** read the whole client/server flow, then reproduced each suspect against the real code: the API route handlers under Node with an in-memory Prisma stand-in and a controlled clock, and two real `PeerSession`s in Chrome talking through a simulated 1.5 s polling mailbox. Each fix gets a one-line control (the same harness with only the fix applied).

<!-- One entry per fixed bug:
- **<bug, in user terms>** (#N) — broken: <root cause, file:line> · found: <how> · fixed: <what changed>
-->

## Phase 2 — Make it good

<!-- What changed in the UI/UX and the thinking behind it. -->

## Phase 3 — Make it secure

| Rank | Issue | Severity | Status |
|:--|:--|:--|:--|
| — | — | — | — |

<!-- For each fixed item: what was done, and what is left and why. -->

## Phase 4 — Make it better

<!-- What I built, why, and what I'd do next with more time. -->

## Key decisions

- _none yet_

## Assumptions

- Only findings reproduced against the real code are tracked as bugs or vulnerabilities. Suspicions that weren't reproduced are listed as open questions, never as confirmed issues.
- Video-call flows (camera/mic) were not covered by the automated harness. They are checked manually with two browsers.
