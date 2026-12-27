import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import {
  baseConfig,
  customDomains,
  flyConfig,
  realtimeConfig,
  standInConfig
} from "../../ops/deploy-config.js"
import { PRODUCTION, REHEARSAL } from "../../ops/model.js"

const base = baseConfig(join(import.meta.dirname, "../.."))
const vars = { RELAY_MAP: "[]", REALTIME_PUBLIC_KEYS: "[]" }

describe("Worker configs for a deploy", () => {
  it("gives production exactly the custom domains wrangler.jsonc lists, forwarding to the production Fly app", () => {
    expect(base.routes[0]).toEqual({ pattern: "cloud.codevisor.dev", custom_domain: true })
    expect(realtimeConfig(base, PRODUCTION, vars)).toMatchObject({
      name: "codevisor-cloud",
      r2_buckets: [{ binding: "SANDBOX_ARCHIVES", bucket_name: "codevisor-sandbox-archives" }],
      routes: base.routes,
      workers_dev: false,
      vars: {
        FORWARD_UNMATCHED_TO: "https://codevisor-cloud.fly.dev",
        FORWARD_MCP_TO: "https://codevisor-mcp.fly.dev",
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
      expect(text).not.toContain("codevisor-mcp.fly.dev")
      expect(text).toContain("realtime-rehearsal.codevisor.dev")
    }
    expect(realtimeConfig(base, REHEARSAL, vars)).toMatchObject({
      r2_buckets: [
        { binding: "SANDBOX_ARCHIVES", bucket_name: "codevisor-sandbox-archives-rehearsal" }
      ],
      vars: { FORWARD_MCP_TO: "https://codevisor-mcp-rehearsal.fly.dev" }
    })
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

  it("maps every production custom domain and hostname in vars to the rehearsal's, and refuses unknown ones", () => {
    const withRealtime = {
      ...base,
      routes: [
        { pattern: "cloud.codevisor.dev", custom_domain: true as const },
        { pattern: "realtime.codevisor.dev", custom_domain: true as const }
      ],
      vars: { ...base.vars, HOOKS_BASE_URL: "https://realtime.codevisor.dev/hooks" }
    }
    expect(realtimeConfig(withRealtime, REHEARSAL, vars)).toMatchObject({
      routes: [
        { pattern: "realtime-rehearsal.codevisor.dev", custom_domain: true },
        { pattern: "rt-rehearsal.codevisor.dev", custom_domain: true }
      ],
      vars: { HOOKS_BASE_URL: "https://rt-rehearsal.codevisor.dev/hooks" }
    })
    expect(customDomains(withRealtime, PRODUCTION)).toEqual([
      "cloud.codevisor.dev",
      "realtime.codevisor.dev"
    ])
    expect(() =>
      realtimeConfig(
        { ...base, routes: [{ pattern: "elsewhere.codevisor.dev", custom_domain: true as const }] },
        REHEARSAL,
        vars
      )
    ).toThrow(/No realtime-rehearsal\.codevisor\.dev counterpart for elsewhere\.codevisor\.dev/)
  })
})

describe("Fly configs for a deploy", () => {
  const cloudToml = readFileSync(join(import.meta.dirname, "../../../cloud/fly.toml"), "utf8")
  const mcpToml = readFileSync(join(import.meta.dirname, "../../../mcp/fly.toml"), "utf8")

  it("points the rehearsal's hosted MCP at the rehearsal cloud and host", () => {
    expect(flyConfig(mcpToml, PRODUCTION, "codevisor-mcp")).toBe(mcpToml)
    const rehearsal = flyConfig(mcpToml, REHEARSAL, REHEARSAL.mcpApp)
    expect(rehearsal).toContain('app = "codevisor-mcp-rehearsal"')
    expect(rehearsal).toContain('PUBLIC_BASE_URL = "https://realtime-rehearsal.codevisor.dev"')
    expect(rehearsal).toContain('CLOUD_URL = "https://codevisor-realtime-rehearsal.fly.dev"')
    expect(rehearsal).not.toContain("codevisor-cloud")
  })

  it("deploys production's fly.toml as written", () => {
    expect(flyConfig(cloudToml, PRODUCTION, "codevisor-cloud")).toBe(cloudToml)
    expect(() => flyConfig(cloudToml, PRODUCTION, "codevisor-mcp")).toThrow(/doesn't name/)
  })

  it("points the rehearsal at its own app and hostnames and turns its scheduled work off", () => {
    const rehearsal = flyConfig(cloudToml, REHEARSAL, REHEARSAL.flyApp)
    expect(rehearsal).toContain('app = "codevisor-realtime-rehearsal"')
    expect(rehearsal).toContain('PUBLIC_BASE_URL = "https://realtime-rehearsal.codevisor.dev"')
    expect(rehearsal).toContain('REALTIME_URL = "https://realtime-rehearsal.codevisor.dev"')
    expect(rehearsal).toContain('SCHEDULED_WORK = "off"')
    expect(rehearsal).not.toContain("cloud.codevisor.dev")
    expect(rehearsal).not.toContain('"codevisor-cloud"')
  })

  it("refuses a rehearsal config that still names production", () => {
    expect(() =>
      flyConfig(`${cloudToml}\nEXTRA = "https://api.codevisor.dev"\n`, REHEARSAL, REHEARSAL.flyApp)
    ).toThrow(/mentions production's api\.codevisor\.dev/)
  })
})
