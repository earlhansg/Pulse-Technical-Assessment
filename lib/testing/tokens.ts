// Test-only: a fixed, well-formed session token per test user, so route tests can seed a row
// with its tokenHash and call the route as that user. Real tokens come from newToken().
import { hashToken } from "@/lib/session";

export function tokenFor(id: string): string {
  return `${id}-`.padEnd(43, "x").slice(0, 43);
}

export const tokenHashFor = (id: string) => hashToken(tokenFor(id));

export const authAs = (id: string) => ({ authorization: `Bearer ${tokenFor(id)}` });
