import { describe, expect, it } from "vitest"
import { z } from "zod"

import { realtimeApp } from "../src/index.js"
import { isRealtimePath, REALTIME_PATHS } from "../src/paths.js"
import wranglerConfig from "../wrangler.jsonc?raw"

const routePatterns = (): string[] => {
  const config = WranglerRoutes.parse(JSON.parse(wranglerConfig))
  return config.routes.map((route) => route.pattern)
}

const samplePath = (path: string): string =>
  path.replaceAll(/:[A-Za-z]+/g, "sample").replace(/\/\*$/, "/sample")

const matchesRoute = (pattern: string, path: string): boolean => {
  const routed = pattern.replace(/^cloud\.codevisor\.dev/, "")
  return routed.endsWith("*") ? path.startsWith(routed.slice(0, -1)) : path === routed
}

describe("realtime paths", () => {
  it("claims every path the realtime Worker serves", () => {
    const served = realtimeApp.routes.map((route) => route.path).filter((path) => path !== "/*")
    const unclaimed = served.filter(
      (path) => path !== "/health" && !isRealtimePath(samplePath(path))
    )

    expect(unclaimed).toEqual([])
  })

  it("routes exactly those paths on cloud.codevisor.dev to the Worker", () => {
    const patterns = routePatterns()
    for (const path of REALTIME_PATHS) {
      expect(
        patterns.some((pattern) => matchesRoute(pattern, samplePath(path))),
        path
      ).toBe(true)
    }
    for (const pattern of patterns) {
      expect(pattern.startsWith("cloud.codevisor.dev/"), pattern).toBe(true)
    }
    expect(patterns.some((pattern) => matchesRoute(pattern, "/api/auth/get-session"))).toBe(false)
    expect(patterns.some((pattern) => matchesRoute(pattern, "/health"))).toBe(false)
  })
})

const WranglerRoutes = z.object({ routes: z.array(z.object({ pattern: z.string() })) })
