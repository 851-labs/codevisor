import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["@codevisor/source"] },
  ssr: { resolve: { conditions: ["@codevisor/source"] } },
  test: {
    include: ["test/node/**/*.test.ts"],
    environment: "node",
    globalSetup: ["./test/setup/global-setup.ts"]
  }
})
