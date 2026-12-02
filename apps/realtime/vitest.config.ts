import { availableParallelism } from "node:os"

import { cloudflareTest } from "@cloudflare/vitest-plugin"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          DEV_AUTH: "1",
          HOOKS_BASE_URL: "http://localhost:8788/hooks",
          RELAY_MAP: JSON.stringify([{ url: "https://relay-test.codevisor.dev", quicPort: 7842 }]),
          RELAY_AUTHORIZE_TOKEN: "relay-secret, relay-next",
          OAUTH_RESULT_WAIT_MS: "1500",
          FORWARD_UNMATCHED_TO: ""
        }
      }
    })
  ],
  environments: {
    ssr: { resolve: { conditions: ["@codevisor/source"] } }
  },
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/node/**"],
    maxWorkers: Math.max(2, Math.floor(availableParallelism() / 4))
  }
})
