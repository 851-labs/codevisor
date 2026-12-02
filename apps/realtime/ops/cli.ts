import { readFileSync } from "node:fs"
import { join } from "node:path"

import { publicKeysOf } from "@codevisor/cloud-realtime"
import { z } from "zod"

import { cloudflareEdge } from "./cloudflare.js"
import { prepare, preflight, rollback, servedTopology, switchOver, topology } from "./cutover.js"
import { authoritativeLookup, watchDns } from "./dns-watch.js"
import { flyctlFly, httpsProbe, originsOf, type Origins } from "./fly.js"
import { servedByRealtime, untilLive } from "./live.js"
import { FAULTS, PRODUCTION, type Fault, type Infra, type Target } from "./model.js"
import { wranglerVersions } from "./workers.js"

type Environment = Readonly<Record<string, string | undefined>>

export const USAGE =
  "Usage: cutover topology [--api]|preflight [--strict]|prepare|switch|rollback [--to <version>]|wait-live --version <id>|watch-dns [--seconds <n>]"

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
  console.log(
    `target: ${context.target.host} (Worker ${context.target.script}, Fly app ${context.target.flyApp})`
  )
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
      await switchOver(context.infra(), routePatterns(context.target))
      return 0
    case "rollback":
      await rollback(context.infra(), routePatterns(context.target), option("to"))
      return 0
    case "wait-live":
      await waitLive(context.infra(), option("version") ?? "")
      return 0
    case "watch-dns":
      await watchHost(context.target, Number(option("seconds") ?? "0"))
      return 0
    default:
      console.error(USAGE)
      return 1
  }
}

const realtimeDirectory = join(import.meta.dirname, "..")

const WranglerRoutes = z.object({ routes: z.array(z.object({ pattern: z.string() })) })

export const routePatterns = (target: Target): string[] =>
  WranglerRoutes.parse(
    JSON.parse(readFileSync(join(realtimeDirectory, "wrangler.jsonc"), "utf8"))
  ).routes.map((route) => `${target.host}${route.pattern.slice(PRODUCTION.host.length)}`)

export const targetOf = (environment: Environment): Target => {
  const host = environment.CUTOVER_HOST || PRODUCTION.host
  const script = environment.CUTOVER_WORKER || PRODUCTION.script
  const flyApp = environment.CUTOVER_FLY_APP || PRODUCTION.flyApp
  const target = {
    ...PRODUCTION,
    host,
    script,
    flyApp,
    flyOrigin: `${flyApp}.fly.dev`,
    zone: environment.CUTOVER_ZONE || PRODUCTION.zone
  }
  const production = [PRODUCTION.host, PRODUCTION.script, PRODUCTION.flyApp]
  const shared = [host, script, flyApp].filter((name, index) => name === production[index]).length
  if (shared !== 0 && shared !== production.length) {
    throw new Error(
      "CUTOVER_HOST, CUTOVER_WORKER and CUTOVER_FLY_APP must all be production's or all be a rehearsal's"
    )
  }
  return target
}

const faultOf = (environment: Environment, target: Target): Fault | undefined => {
  const requested = environment.CUTOVER_INJECT_FAILURE
  if (requested === undefined || requested === "" || requested === "none") return undefined
  const fault = FAULTS.find((candidate) => candidate === requested)
  if (fault === undefined) throw new Error(`Unknown CUTOVER_INJECT_FAILURE ${requested}`)
  if (target.host === PRODUCTION.host) throw new Error("Failures can't be injected into production")
  return fault
}

const cutoverContext = (environment: Environment) => {
  const required = (name: string): string => {
    const value = environment[name]
    if (value === undefined || value === "") throw new Error(`${name} is not set`)
    return value
  }
  const target = targetOf(environment)
  const fault = faultOf(environment, target)
  const defaults = originsOf(target)
  const origins: Origins = {
    host: environment.CUTOVER_HOST_ORIGIN || defaults.host,
    flyOrigin: environment.CUTOVER_FLY_ORIGIN || defaults.flyOrigin
  }
  const infra = (): Infra => {
    const token = required("CLOUDFLARE_API_TOKEN")
    return {
      target,
      fault,
      whileInterruptible: onInterrupt,
      edge: cloudflareEdge(
        {
          token,
          accountId: required("CLOUDFLARE_ACCOUNT_ID"),
          ...(environment.CLOUDFLARE_API_BASE ? { apiBase: environment.CLOUDFLARE_API_BASE } : {})
        },
        target
      ),
      versions: wranglerVersions(realtimeDirectory, token, target),
      fly: flyctlFly(target, origins),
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
  return { target, origins, infra, realtimeVars }
}

const onInterrupt = (restore: () => Promise<void>): (() => void) => {
  const handle = (signal: NodeJS.Signals) => {
    console.error(`${signal} in the middle of the DNS move: reattaching the custom domain`)
    void restore().finally(() => process.exit(130))
  }
  process.once("SIGINT", handle)
  process.once("SIGTERM", handle)
  return () => {
    process.off("SIGINT", handle)
    process.off("SIGTERM", handle)
  }
}

const watchHost = async (target: Target, seconds: number): Promise<void> => {
  let stopped = false
  const stop = () => void (stopped = true)
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  const deadline = seconds > 0 ? Date.now() + seconds * 1_000 : Number.POSITIVE_INFINITY
  await watchDns({
    host: target.host,
    lookup: await authoritativeLookup(target.host, target.zone),
    log: (line) => console.log(line),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    running: () => !stopped && Date.now() < deadline
  })
}

const waitLive = (infra: Infra, version: string): Promise<void> =>
  untilLive(infra, {
    what: `realtime version ${version}`,
    check: async () => servedByRealtime(version)(await infra.probe.host("/internal/health"))
  })
