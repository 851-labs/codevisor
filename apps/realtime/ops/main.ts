import { readFileSync } from "node:fs"
import { join } from "node:path"

import { publicKeysOf } from "@codevisor/cloud-realtime"
import { z } from "zod"

import { cloudflareEdge } from "./cloudflare.js"
import { prepare, preflight, rollback, servedTopology, switchOver, topology } from "./cutover.js"
import { flyctlFly, httpsProbe } from "./fly.js"
import { servedByRealtime, untilLive } from "./live.js"
import type { Infra } from "./model.js"
import { wranglerVersions } from "./workers.js"

const realtimeDirectory = join(import.meta.dirname, "..")

const required = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value === "") {
    console.error(`${name} is not set`)
    process.exit(1)
  }
  return value
}

const routePatterns = (): string[] => {
  const config = WranglerRoutes.parse(
    JSON.parse(readFileSync(join(realtimeDirectory, "wrangler.jsonc"), "utf8"))
  )
  return config.routes.map((route) => route.pattern)
}

const infra = (): Infra => {
  const token = required("CLOUDFLARE_API_TOKEN")
  return {
    edge: cloudflareEdge({ token, accountId: required("CLOUDFLARE_ACCOUNT_ID") }),
    versions: wranglerVersions(realtimeDirectory, token),
    fly: flyctlFly(),
    probe: httpsProbe(),
    log: (line) => console.log(line),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now()
  }
}

const realtimeVars = (): Record<string, string> => ({
  REALTIME_PUBLIC_KEYS: publicKeysOf(required("REALTIME_SIGNING_KEY")),
  RELAY_MAP: required("RELAY_MAP")
})

const [command, ...args] = process.argv.slice(2)
const option = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? undefined : args[index + 1]
}

switch (command) {
  case "topology":
    if (args.includes("--api")) console.log(await topology(infra()))
    else console.log(await servedTopology({ probe: httpsProbe() }))
    break
  case "preflight":
    await preflight(infra(), args.includes("--strict"))
    break
  case "prepare":
    await prepare(infra(), realtimeVars())
    break
  case "switch":
    await switchOver(infra(), routePatterns())
    break
  case "rollback":
    await rollback(infra(), routePatterns(), option("to"))
    break
  case "wait-live": {
    const version = option("version") ?? ""
    const live = infra()
    await untilLive(live, {
      what: `realtime version ${version}`,
      check: async () => servedByRealtime(version)(await live.probe.host("/internal/health"))
    })
    break
  }
  default:
    console.error(
      "Usage: cutover topology [--api]|preflight [--strict]|prepare|switch|rollback [--to <version>]|wait-live --version <id>"
    )
    process.exit(1)
}

const WranglerRoutes = z.object({ routes: z.array(z.object({ pattern: z.string() })) })
