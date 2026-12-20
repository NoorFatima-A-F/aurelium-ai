import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globals: false,
    // Child processes (not worker threads) so tests can switch process.env.TZ.
    pool: "forks",
    typecheck: {
      tsconfig: "./tsconfig.test.json",
    },
  },
  resolve: {
    extensions: [".ts", ".js"],
  },
});
