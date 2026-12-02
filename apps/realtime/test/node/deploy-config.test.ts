import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { baseConfig, realtimeConfig, standInConfig } from "../../ops/deploy-config.js"
import { PRODUCTION, REHEARSAL } from "../../ops/model.js"

const base = baseConfig(join(import.meta.dirname, "../.."))
const vars = { RELAY_MAP: "[]", REALTIME_PUBLIC_KEYS: "[]" }

describe("Worker configs for a deploy", () => {
  it("gives production only the custom domain it already has, forwarding to the production Fly app", () => {
    expect(realtimeConfig(base, PRODUCTION, vars)).toMatchObject({
      name: "codevisor-cloud",
      routes: [{ pattern: "cloud.codevisor.dev", custom_domain: true }],
      workers_dev: false,
      vars: {
        FORWARD_UNMATCHED_TO: "https://codevisor-cloud.fly.dev",
        HOOKS_BASE_URL: "https://cloud.codevisor.dev/hooks"
      }
    })
  })

  it("never lets a rehearsal config name a production hostname, Worker or Fly app", () => {
    for (const config of [
      realtimeConfig(base, REHEARSAL, vars),
      standInConfig(base, REHEARSAL, vars)
    ]) {
      const text = JSON.stringify(config)
      expect(text).not.toContain("cloud.codevisor.dev")
      expect(text).not.toContain('"codevisor-cloud"')
      expect(text).toContain("realtime-rehearsal.codevisor.dev")
    }
    expect(() =>
      realtimeConfig(base, REHEARSAL, { ...vars, EXTRA: "https://cloud.codevisor.dev" })
    ).toThrow(/mentions production's cloud\.codevisor\.dev/)
  })

  it("gives the stand-in the same Durable Object migrations and cron as the combined Worker", () => {
    expect(standInConfig(base, REHEARSAL, vars)).toMatchObject({
      migrations: base.migrations,
      triggers: { crons: ["*/15 * * * *"] }
    })
  })
})
