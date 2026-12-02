import { describe, expect, it } from "vitest"
import { z } from "zod"

import { realtimeApp } from "../src/index.js"
import { isRealtimePath } from "../src/paths.js"
import wranglerConfig from "../wrangler.jsonc?raw"

const samplePath = (path: string): string =>
  path.replaceAll(/:[A-Za-z]+/g, "sample").replace(/\/\*$/, "/sample")

describe("realtime paths", () => {
  it("claims every path the realtime Worker serves", () => {
    const served = realtimeApp.routes.map((route) => route.path).filter((path) => path !== "/*")
    const unclaimed = served.filter(
      (path) => path !== "/health" && !isRealtimePath(samplePath(path))
    )

    expect(unclaimed).toEqual([])
  })

  it("takes all of cloud.codevisor.dev and realtime.codevisor.dev as custom domains, and forwards the rest to Fly", () => {
    const config = DeployedConfig.parse(JSON.parse(wranglerConfig))

    expect(config.routes).toEqual([
      { pattern: "cloud.codevisor.dev", custom_domain: true },
      { pattern: "realtime.codevisor.dev", custom_domain: true }
    ])
    expect(config.workers_dev).toBe(false)
    expect(config.vars.FORWARD_UNMATCHED_TO).toBe("https://codevisor-cloud.fly.dev")
    expect(config.triggers.crons).toEqual(["*/15 * * * *"])
  })
})

const DeployedConfig = z.object({
  routes: z.array(z.object({ pattern: z.string(), custom_domain: z.boolean().optional() })),
  workers_dev: z.boolean(),
  vars: z.record(z.string(), z.string()),
  triggers: z.object({ crons: z.array(z.string()) })
})
