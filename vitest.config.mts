import { defineConfig } from "vitest/config";

// Only the app's own sources hold vitest tests (next to the file they cover, as `*.test.ts`).
// Scoping discovery keeps tooling folders with other test runners out of `npm test`.
export default defineConfig({
  test: {
    include: ["app/**/*.test.{ts,tsx}", "lib/**/*.test.ts"],
  },
});
