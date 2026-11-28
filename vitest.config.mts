import { defineConfig } from "vitest/config";

// Only the app's own sources hold vitest tests (next to the file they cover, as `*.test.ts`).
// Scoping discovery keeps tooling folders with other test runners out of `npm test`.
export default defineConfig({
  // Route handlers import through the `@/` alias from tsconfig.json.
  resolve: { tsconfigPaths: true },
  test: {
    include: ["app/**/*.test.{ts,tsx}", "lib/**/*.test.ts"],
    // Tests mock `@/lib/prisma`. An unroutable URL makes a missed mock fail fast instead of
    // reaching a real database.
    env: { DATABASE_URL: "postgresql://127.0.0.1:1/unused" },
  },
});
