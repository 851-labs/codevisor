import { readFileSync } from "node:fs"
import { join } from "node:path"

import { publicKeysOf } from "@codevisor/cloud-realtime"
import { z } from "zod"

import { cloudflareEdge } from "./cloudflare.js"
import { prepare, preflight, rollback, servedTopology, switchOver, topology } from "./cutover.js"
import { flyctlFly, httpsProbe, productionOrigins, type Origins } from "./fly.js"
import { servedByRealtime, untilLive } from "./live.js"
import type { Infra } from "./model.js"
import { wranglerVersions } from "./workers.js"

type Environment = Readonly<Record<string, string | undefined>>

export const USAGE =
  "Usage: cutover topology [--api]|preflight [--strict]|prepare|switch|rollback [--to <version>]|wait-live --version <id>"

export const runCutover = async (
  argv: ReadonlyArray<string>,
  environment: Environment
): Promise<number> => {
  const [command, ...args] = argv
  const context = cutoverContext(environment)
  const option = (name: string): string | undefined => {
    const index = args.indexOf(`--${name}`)
    return index === -1 ? undefined : args[index + 1]
  }
  switch (command) {
    case "topology":
      if (args.includes("--api")) console.log(await topology(context.infra()))
      else console.log(await servedTopology({ probe: httpsProbe(context.origins) }))
      return 0
    case "preflight":
      await preflight(context.infra(), args.includes("--strict"))
      return 0
    case "prepare":
      await prepare(context.infra(), context.realtimeVars())
      return 0
    case "switch":
      await switchOver(context.infra(), routePatterns())
      return 0
    case "rollback":
      await rollback(context.infra(), routePatterns(), option("to"))
      return 0
    case "wait-live":
      await waitLive(context.infra(), option("version") ?? "")
      return 0
    default:
      console.error(USAGE)
      return 1
  }
}

const realtimeDirectory = join(import.meta.dirname, "..")

const WranglerRoutes = z.object({ routes: z.array(z.object({ pattern: z.string() })) })

export const routePatterns = (): string[] =>
  WranglerRoutes.parse(
    JSON.parse(readFileSync(join(realtimeDirectory, "wrangler.jsonc"), "utf8"))
  ).routes.map((route) => route.pattern)

const cutoverContext = (environment: Environment) => {
  const required = (name: string): string => {
    const value = environment[name]
    if (value === undefined || value === "") throw new Error(`${name} is not set`)
    return value
  }
  const origins: Origins = {
    host: environment.CUTOVER_HOST_ORIGIN || productionOrigins.host,
    flyOrigin: environment.CUTOVER_FLY_ORIGIN || productionOrigins.flyOrigin
  }
  const infra = (): Infra => {
    const token = required("CLOUDFLARE_API_TOKEN")
    return {
      edge: cloudflareEdge({
        token,
        accountId: required("CLOUDFLARE_ACCOUNT_ID"),
        ...(environment.CLOUDFLARE_API_BASE ? { apiBase: environment.CLOUDFLARE_API_BASE } : {})
      }),
      versions: wranglerVersions(realtimeDirectory, token),
      fly: flyctlFly(origins),
      probe: httpsProbe(origins),
      log: (line) => console.log(line),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now()
    }
  }
  const realtimeVars = (): Record<string, string> => ({
    REALTIME_PUBLIC_KEYS: publicKeysOf(required("REALTIME_SIGNING_KEY")),
    RELAY_MAP: required("RELAY_MAP")
  })
  return { origins, infra, realtimeVars }
}

const waitLive = (infra: Infra, version: string): Promise<void> =>
  untilLive(infra, {
    what: `realtime version ${version}`,
    check: async () => servedByRealtime(version)(await infra.probe.host("/internal/health"))
  })
