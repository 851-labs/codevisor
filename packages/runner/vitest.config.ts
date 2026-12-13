import { defineTestConfig } from "@codevisor/vitest-config"

export default defineTestConfig({
  test: {
    coverage: {
      include: ["src/**/*.ts"],
      exclude: [
        "**/dist/**",
        "**/*.test.ts",
        "src/test-support.ts",
        "src/main.ts",
        "src/process-transport.ts",
        "src/runner-process.ts",
        "src/runner-faults.ts",
        "src/standalone/standalone-main.ts"
      ],
      provider: "v8",
      thresholds: { branches: 70, functions: 80, lines: 80, statements: 80 }
    }
  }
})
