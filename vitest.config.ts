import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["GitNexus/**", "node_modules/**", "dist/**"],
    testTimeout: 15000,
  },
});
