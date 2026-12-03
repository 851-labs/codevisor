import { defineTestConfig } from "@codevisor/vitest-config"

export default defineTestConfig({
  test: {
    env: { CODEVISOR_COMMAND_PRIORITY: "normal" },
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    setupFiles: ["./src/test-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      include: ["src/**/*.ts"],
      exclude: [
        "**/dist/**",
        "**/*.test.ts",
        "src/test-support.ts",
        "src/test-setup.ts",
        "src/test-support-resources.ts",
        "src/infra/sandbox-test-support.ts",
        "src/infra/sandbox-manager-test-support.ts",
        "src/changes-test-support.ts",
        "src/test-support-agents.ts",
        "src/test-support-questions.ts",
        "src/test-support-stubs.ts",
        "src/test-support-net.ts",
        "src/cli/support-test-support.ts",
        "src/routes/harness-auth-test-support.ts",
        "src/routes/auto-resume-scheduler-test-support.ts",
        "src/infra/shared-accounts-test-support.ts",
        "src/infra/mcp-oauth-test-support.ts",
        "src/infra/cloud-inbox-test-support.ts",
        "src/plugins/plugin-test-support.ts",
        "src/plugins/plugin-catalog-test-support.ts",
        "src/plugins/events/plugin-events-test-support.ts",
        "src/plugins/accounts/plugin-oauth-test-support.ts",
        "src/routes/session-test-support.ts",
        "src/routes/bot-test-support.ts",
        "src/routes/fleet-test-support.ts",
        "src/routes/gateway-test-support.ts",
        "src/routes/response-test-support.ts",
        "src/routes/project-setup-test-support.ts",
        "src/main.ts",
        "src/serve.ts",
        "src/serve-boot.ts",
        "src/sandbox-boot.ts",
        "src/runner-boot.ts",
        "src/serve-self-updater.ts",
        "src/cli.ts",
        "src/cli/wiring.ts",
        "src/terminal-proxy.ts",
        "src/infra/cloud-bridge.ts",
        "src/infra/cloud-bridge-socket.ts",
        "src/infra/cloud-proxy-handlers.ts",
        "src/infra/cloud-tunnel.ts"
      ],
      provider: "v8",
      thresholds: { branches: 80, functions: 80, lines: 80, statements: 80 }
    }
  }
})
