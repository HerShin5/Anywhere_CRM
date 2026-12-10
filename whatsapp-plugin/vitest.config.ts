import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 20_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    // Explicit test-auth switch: crm-auth only honors it under NODE_ENV=test
    // from a loopback peer with no configured secret (see src/server/crm-auth.ts).
    env: { WHATSAPP_ALLOW_TEST_AUTH: "1" }
  }
});

