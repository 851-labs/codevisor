import { createRequire } from "node:module"
import { availableParallelism } from "node:os"
import path from "node:path"

import { cloudflareTest } from "@cloudflare/vitest-plugin"
import { DEV_REALTIME_SIGNING_KEY } from "@codevisor/cloud-realtime"
import { defineConfig } from "vitest/config"

const pgRequire = createRequire(createRequire(import.meta.url).resolve("pg"))

process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
  "postgres://unused:unused@127.0.0.1:9/unused"

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          DEV_AUTH: "1",
          RESEND_API_KEY: "",
          PUBLIC_BASE_URL: "http://localhost:8787",
          HOOKS_BASE_URL: "http://localhost:8787/hooks",
          INSTANCE_NAME: "Codevisor Cloud (test)",
          RELAY_MAP: JSON.stringify([{ url: "https://relay-test.codevisor.dev", quicPort: 7842 }]),
          RELAY_AUTHORIZE_TOKEN: "relay-secret, relay-next",
          OAUTH_RESULT_WAIT_MS: "1500",
          REALTIME_SIGNING_KEY: DEV_REALTIME_SIGNING_KEY
        }
      }
    })
  ],
  environments: {
    ssr: { resolve: { conditions: ["@codevisor/source"] } }
  },
  resolve: {
    alias: {
      "pg-protocol": pgRequire.resolve("pg-protocol"),
      "pg-cloudflare": path.join(
        path.dirname(pgRequire.resolve("pg-cloudflare/package.json")),
        "dist/index.js"
      )
    }
  },
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/node/**"],
    maxWorkers: Math.max(2, Math.floor(availableParallelism() / 4)),
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/database-setup.ts"]
  }
})
