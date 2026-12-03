import { defineTestConfig } from "@codevisor/vitest-config"

export default defineTestConfig({
  test: {
    env: { CODEVISOR_COMMAND_PRIORITY: "normal" },
    setupFiles: ["./src/test-setup.ts"],
    testTimeout: 30_000,
    coverage: {
      include: ["src/**/*.ts"],
      exclude: ["**/*.test.ts", "src/test-setup.ts"],
      provider: "v8",
      thresholds: { branches: 80, functions: 80, lines: 80, statements: 80 }
    }
  }
})
