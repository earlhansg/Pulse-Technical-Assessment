// Server-side session identity (#8). /api/join hands each tab a random secret token, and every
// other route works out who is calling from that token alone. The id in Presence is only a public
// handle for the map: peers learn it from /api/poll, so it must never grant anything.
//
// The token is 256 random bits, so a plain SHA-256 is enough to store it: there is nothing to
// brute-force, and a leaked table holds no usable token. It lives in the tab's memory and travels
// in an Authorization header (in the leave beacon's body, which cannot set headers), never in a URL.
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes as base64url, no padding

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// The token from `Authorization: Bearer <token>`, or null when it is missing or malformed.
export function bearerToken(request: Request): string | null {
  const match = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "");
  return match && isToken(match[1]) ? match[1] : null;
}

export function isToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

// The caller's presence row, or null when the token is absent, malformed or matches no row
// (never issued, or the row was reaped or left).
export async function findCaller(token: string | null) {
  if (!isToken(token)) return null;
  return prisma.presence.findUnique({ where: { tokenHash: hashToken(token) } });
}
