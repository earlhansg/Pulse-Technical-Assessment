// Per-route rate limits (#9), counted in Postgres so they hold across serverless instances: an
// in-memory counter would be per instance, and Vercel runs many. Each call is one atomic upsert on
// a fixed-window counter, so no extra service (Redis) and no transaction over the pooler.
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";

export const RATE_WINDOW_MS = 60_000;

// Calls allowed per caller per window. Each is at least twice what a real client needs: a client
// with a request out polls every 300 ms (HANDSHAKE_POLL_INTERVAL_MS, #12), and back-to-back
// requests can keep that up for a minute, so up to 200 polls a minute (40 when idle). A call's
// offer/answer/ICE burst plus a video renegotiation is a few dozen signals, and a client re-joins
// at most once per 30 s. Join is per IP, and many users can share one (mobile carrier NAT,
// offices), so it gets the most room.
export const RATE_LIMITS = {
  join: 30,
  poll: 400,
  signal: 120,
} as const;

export type RateRoute = keyof typeof RATE_LIMITS;

// Undelivered signals a mailbox may hold (#9). The recipient's poll drains it every 1.5 s, so a
// real client never comes near these. The pair cap stops one sender from filling a mailbox and
// shutting everyone else out. The total bounds the worst case (200 × 64 KB) until the next drain.
export const MAILBOX_LIMITS = {
  perSender: 50,
  total: 200,
} as const;

export type RateResult = { ok: true } | { ok: false; retryAfterS: number };

// Counts this call against `route` for `subject` (a session's public handle, or `clientKey`).
// The route must call it before any write, so a refused call changes nothing but the counter.
export async function rateLimit(
  route: RateRoute,
  subject: string,
  now: number = Date.now(),
): Promise<RateResult> {
  const window = Math.floor(now / RATE_WINDOW_MS);
  const expiresAt = (window + 1) * RATE_WINDOW_MS;
  const key = `${route}:${subject}:${window}`;
  // A unique `where` and plain create/update data, so Prisma runs this as one native
  // INSERT … ON CONFLICT DO UPDATE: concurrent calls can't both read the same count.
  const { count } = await prisma.rateLimit.upsert({
    where: { key },
    create: { key, count: 1, expiresAt: new Date(expiresAt) },
    update: { count: { increment: 1 } },
  });
  if (count <= RATE_LIMITS[route]) return { ok: true };
  return { ok: false, retryAfterS: Math.ceil((expiresAt - now) / 1000) };
}

// Who is calling /api/join, before they have a session: a SHA-256 of the client IP, so the raw IP
// is never stored. On Vercel the platform sets these headers. Elsewhere a client can set them
// itself, so the join limit is only as good as the proxy in front. No header (local dev) means
// one shared bucket.
export function clientKey(request: Request): string {
  const ip =
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  return createHash("sha256").update(ip).digest("hex");
}

export function tooManyRequests(retryAfterS: number, error = "too many requests"): Response {
  return Response.json(
    { error },
    { status: 429, headers: { "Retry-After": String(retryAfterS) } },
  );
}
