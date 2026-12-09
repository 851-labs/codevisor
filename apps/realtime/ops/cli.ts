import { readFileSync } from "node:fs"
import { join } from "node:path"

import { publicKeysOf } from "@codevisor/cloud-realtime"

import { advertise, unadvertise, type AdvertiseIo } from "./advertise.js"
import { addApiHost, removeApiHost, type ApiHostIo } from "./api-host.js"
import { cloudflareApi, cloudflareEdge } from "./cloudflare.js"
import {
  baseConfig,
  customDomains,
  flyConfig,
  realtimeConfig,
  standInConfig
} from "./deploy-config.js"
import { authoritativeAnswers, authoritativeLookup, authoritativeNameservers } from "./dns-query.js"
import { watchDns } from "./dns-watch.js"
import { exercise, holdConnection } from "./exercise.js"
import { flyRollback } from "./fly-rollback.js"
import { flyctlApiHost, httpsProbe, originsOf, pinnedProbe, type Origins } from "./fly.js"
import { servedByCombinedWorker, untilLive } from "./live.js"
import { FAULTS, PRODUCTION, REHEARSAL, type Fault, type Infra, type Target } from "./model.js"
import { run } from "./processes.js"
import {
  deployRealtime,
  detachHostname,
  measureHop,
  preflight,
  rollback,
  served
} from "./realtime.js"
import { wranglerWorkers } from "./workers.js"
import { askAuthoritative, setNegativeTtl } from "./zone-soa.js"

type Environment = Readonly<Record<string, string | undefined>>

export const USAGE =
  "Usage: realtime-ops [--target production|rehearsal] served|preflight --expect combined|realtime|go-live|deploy|rollback --to <version>|measure|watch-dns [--seconds <n>]|rehearsal-setup|rehearsal-teardown|add-api-host|remove-api-host|detach-hostname --host <hostname>|advertise|unadvertise|zone-negative-ttl --seconds <n>|exercise [--hold <seconds>]|names|fly-config --app cloud|mcp|fly-rollback --app cloud|mcp --to <release>"

const directory = join(import.meta.dirname, "..")

export const runOps = async (
  argv: ReadonlyArray<string>,
  environment: Environment
): Promise<number> => {
  const option = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`)
    return index === -1 ? undefined : argv[index + 1]
  }
  const command = argv.find(
    (arg, index) => !arg.startsWith("--") && !(argv[index - 1]?.startsWith("--") ?? false)
  )
  const context = opsContext(environment, option("target") ?? "production")
  console.error(
    `target: ${context.target.host} (Worker ${context.target.script}, Fly app ${context.target.flyApp})`
  )
  switch (command) {
    case "names":
      console.log(
        [
          `host=${context.target.host}`,
          `fly_app=${context.target.flyApp}`,
          `fly_origin=${context.target.flyOrigin}`,
          `mcp_app=${context.target.mcpApp}`,
          `mcp_origin=${context.target.mcpOrigin}`
        ].join("\n")
      )
      return 0
    case "fly-config": {
      const app = flyAppOf(context.target, option("app"))
      process.stdout.write(flyConfig(readFileSync(app.toml, "utf8"), context.target, app.name))
      return 0
    }
    case "fly-rollback": {
      const app = flyAppOf(context.target, option("app"))
      await flyRollback({
        app: app.name,
        version: requiredOption(option("to"), "fly-rollback needs --to <release>"),
        config: flyConfig(readFileSync(app.toml, "utf8"), context.target, app.name),
        configBeside: app.toml,
        env:
          app.name === context.target.flyApp
            ? { RELAY_MAP: requiredOption(environment.RELAY_MAP, "RELAY_MAP is not set") }
            : {},
        log: (line) => console.log(line)
      })
      return 0
    }
    case "served":
      console.log(await served({ probe: httpsProbe(context.origins) }))
      return 0
    case "preflight":
      await preflight(
        context.infra(),
        context.plan(option("expect") === "realtime" ? "realtime" : "combined", true)
      )
      return 0
    case "go-live":
      await deployRealtime(context.infra(), context.plan("combined", true))
      return 0
    case "deploy":
      await deployRealtime(context.infra(), context.plan("realtime", false))
      return 0
    case "rollback":
      await rollback(context.infra(), requiredOption(option("to"), "rollback needs --to <version>"))
      return 0
    case "measure":
      await measureHop(context.infra(), Number(option("samples") ?? "20"))
      return 0
    case "watch-dns":
      await watchHost(context.target, Number(option("seconds") ?? "0"))
      return 0
    case "rehearsal-setup":
      await rehearsalSetup(context.infra(), context.resolvesHost, context.realtimeVars())
      return 0
    case "add-api-host":
      await addApiHost(
        apiHostIo(context),
        requiredOption(environment.CLOUDFLARE_ACCOUNT_ID, "CLOUDFLARE_ACCOUNT_ID is not set")
      )
      return 0
    case "advertise":
      await advertise(advertiseIo(context))
      return 0
    case "unadvertise":
      await unadvertise(advertiseIo(context))
      return 0
    case "detach-hostname": {
      const hostname = requiredOption(option("host"), "detach-hostname needs --host <hostname>")
      await detachHostname(context.infra(), hostname, async () => {
        const discovery = await fetch(`${context.origins.host}/.well-known/codevisor`)
        return (await discovery.text()).includes(`//${hostname}`)
      })
      return 0
    }
    case "remove-api-host":
      await removeApiHost(apiHostIo(context))
      return 0
    case "zone-negative-ttl":
      await setNegativeTtl(
        {
          api: cloudflareApi({
            token: context.token(),
            ...(environment.CLOUDFLARE_API_BASE ? { apiBase: environment.CLOUDFLARE_API_BASE } : {})
          }),
          zone: context.target.zone,
          nameservers: () => authoritativeNameservers(context.target.zone),
          ask: askAuthoritative,
          log: (line) => console.log(line),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          now: () => Date.now()
        },
        Number(option("seconds"))
      )
      return 0
    case "exercise": {
      if (context.target !== REHEARSAL)
        throw new Error("exercise signs in with dev auth; rehearsal only")
      const io = {
        origins: context.origins,
        log: (line: string) => console.log(line),
        now: () => Date.now(),
        sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
      }
      const hold = option("hold")
      if (hold === undefined) await exercise(io)
      else await holdConnection(io, Number(hold))
      return 0
    }
    case "rehearsal-teardown":
      await rehearsalTeardown(context.infra(), context.token(), apiHostIo(context))
      return 0
    default:
      console.error(USAGE)
      return 1
  }
}

const requiredOption = (value: string | undefined, message: string): string => {
  if (value === undefined || value === "") throw new Error(message)
  return value
}

const opsContext = (environment: Environment, targetName: string) => {
  const required = (name: string): string => requiredOption(environment[name], `${name} is not set`)
  const target = targetOf(targetName)
  const fault = faultOf(environment, target)
  const defaults = originsOf(target)
  const origins: Origins = {
    host: environment.OPS_HOST_ORIGIN || defaults.host,
    flyOrigin: environment.OPS_FLY_ORIGIN || defaults.flyOrigin
  }
  const token = () => required("CLOUDFLARE_API_TOKEN")
  const infra = (): Infra => ({
    target,
    published: async (host) => {
      if (environment.OPS_HOST_ORIGIN) {
        console.log(`probes use an explicit origin, so ${host}'s publication isn't checked`)
        return true
      }
      return (await (await authoritativeLookup(host, target.zone))().catch(() => [])).length > 0
    },
    fault,
    edge: cloudflareEdge(
      {
        token: token(),
        accountId: required("CLOUDFLARE_ACCOUNT_ID"),
        ...(environment.CLOUDFLARE_API_BASE ? { apiBase: environment.CLOUDFLARE_API_BASE } : {})
      },
      target
    ),
    workers: wranglerWorkers(directory, token(), target),
    probe: httpsProbe(origins),
    log: (line) => console.log(line),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now()
  })
  const realtimeVars = () => ({
    RELAY_MAP: required("RELAY_MAP"),
    REALTIME_PUBLIC_KEYS: publicKeysOf(required("REALTIME_SIGNING_KEY"))
  })
  const plan = (expect: "combined" | "realtime", strict: boolean) => ({
    expect,
    strict,
    config: realtimeConfig(baseConfig(directory), target, realtimeVars()),
    hosts: customDomains(baseConfig(directory), target),
    secrets: present(environment, [
      "FORWARD_SECRET",
      "RELAY_AUTHORIZE_TOKEN",
      "LINEAR_WEBHOOK_SECRET",
      "SENTRY_WEBHOOK_SECRET"
    ])
  })
  const resolvesHost = !environment.OPS_HOST_ORIGIN
  const apiBase = environment.CLOUDFLARE_API_BASE
    ? { apiBase: environment.CLOUDFLARE_API_BASE }
    : {}
  return { target, origins, infra, plan, token, resolvesHost, realtimeVars, apiBase }
}

const targetOf = (name: string): Target => {
  if (name === "production") return PRODUCTION
  if (name === "rehearsal") return REHEARSAL
  throw new Error(`Unknown target ${name}`)
}

const faultOf = (environment: Environment, target: Target): Fault | undefined => {
  const requested = environment.OPS_INJECT_FAILURE
  if (requested === undefined || requested === "" || requested === "none") return undefined
  const fault = FAULTS.find((candidate) => candidate === requested)
  if (fault === undefined) throw new Error(`Unknown OPS_INJECT_FAILURE ${requested}`)
  if (target === PRODUCTION) throw new Error("Failures can't be injected into production")
  return fault
}

const present = (environment: Environment, names: ReadonlyArray<string>): Record<string, string> =>
  Object.fromEntries(
    names.flatMap((name) => {
      const value = environment[name]
      return value === undefined || value === "" ? [] : [[name, value]]
    })
  )

const rehearsalOnly = (infra: Infra): void => {
  if (infra.target !== REHEARSAL) {
    throw new Error("Only the rehearsal target can be set up or torn down")
  }
}

const rehearsalSetup = async (
  infra: Infra,
  resolvesHost: boolean,
  vars: Readonly<Record<string, string>>
): Promise<void> => {
  rehearsalOnly(infra)
  const service = await infra.edge.customDomainService()
  if (service !== undefined && service !== infra.target.script) {
    throw new Error(`${infra.target.host} already belongs to ${service}; refusing`)
  }
  const version = await infra.workers.deploy({
    config: standInConfig(baseConfig(directory), infra.target, vars),
    secrets: {}
  })
  if (resolvesHost) {
    const lookup = await authoritativeLookup(infra.target.host, infra.target.zone)
    await untilLive(infra, {
      what: `${infra.target.host} published by Cloudflare's nameservers`,
      check: async () => (await lookup()).length > 0,
      timeoutMs: 300_000,
      consecutive: 1
    })
  }
  await untilLive(infra, {
    what: `the stand-in combined Worker ${version} on ${infra.target.host}`,
    check: async () => servedByCombinedWorker(await infra.probe.host("/health")),
    timeoutMs: 300_000
  })
}

const rehearsalTeardown = async (
  infra: Infra,
  token: string,
  apiHost: ApiHostIo
): Promise<void> => {
  rehearsalOnly(infra)
  await removeApiHost(apiHost)
  const service = await infra.edge.customDomainService()
  if (service !== undefined && service !== infra.target.script) {
    throw new Error(
      `${infra.target.host} belongs to ${service}, not the rehearsal Worker; refusing`
    )
  }
  await run("bunx", ["wrangler", "delete", "--name", infra.target.script, "--force"], {
    cwd: directory,
    env: { CLOUDFLARE_API_TOKEN: token }
  })
  infra.log(`deleted the Worker ${infra.target.script} with its custom domain ${infra.target.host}`)
}

const watchHost = async (target: Target, seconds: number): Promise<void> => {
  let stopped = false
  const stop = () => void (stopped = true)
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  const deadline = seconds > 0 ? Date.now() + seconds * 1_000 : Number.POSITIVE_INFINITY
  const hosts = [...new Set([target.host, ...Object.values(target.hostnames), target.apiHost])]
  await Promise.all(
    hosts.map(async (host) =>
      watchDns({
        host,
        lookup: await authoritativeAnswers(host, target.zone),
        log: (line) => console.log(line),
        now: () => Date.now(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        running: () => !stopped && Date.now() < deadline
      })
    )
  )
}

const apiHostIo = (context: ReturnType<typeof opsContext>): ApiHostIo => {
  const { target } = context
  const address = async () => {
    const answers = await (await authoritativeLookup(target.apiHost, target.zone))()
    const ipv4 = answers.find((answer) => answer.includes("."))
    if (ipv4 === undefined)
      throw new Error(`${target.apiHost} has no address on Cloudflare's nameservers yet`)
    return ipv4
  }
  return {
    target,
    api: cloudflareApi({ token: context.token(), ...context.apiBase }),
    fly: flyctlApiHost(target),
    published: async (host) =>
      (await (await authoritativeLookup(host, target.zone))().catch(() => [])).length > 0,
    pinned: pinnedProbe(target.apiHost, address),
    advertised: async () => {
      const discovery = await fetch(`${context.origins.host}/.well-known/codevisor`)
      return (await discovery.text()).includes(`//${target.apiHost}`)
    },
    log: (line) => console.log(line),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now()
  }
}

const advertiseIo = (context: ReturnType<typeof opsContext>): AdvertiseIo => {
  const { target } = context
  return {
    target,
    api: cloudflareApi({ token: context.token(), ...context.apiBase }),
    published: async (host) =>
      (await (await authoritativeLookup(host, target.zone))().catch(() => [])).length > 0,
    discovery: async () => {
      const response = await fetch(
        `${context.origins.host}/.well-known/codevisor?probe=${Date.now()}`
      )
      return response.json()
    },
    setFlyEnv: async (values) => {
      const set = Object.entries(values).filter(([, value]) => value !== undefined)
      const unset = Object.entries(values).filter(([, value]) => value === undefined)
      if (set.length > 0) {
        await run("flyctl", ["secrets", "import", "--app", target.flyApp], {
          input: set.map(([name, value]) => `${name}="""${value}"""`).join("\n")
        })
      }
      if (unset.length > 0) {
        await run("flyctl", [
          "secrets",
          "unset",
          ...unset.map(([name]) => name),
          "--app",
          target.flyApp
        ])
      }
    },
    log: (line) => console.log(line),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now()
  }
}

const flyAppOf = (
  target: Target,
  app: string | undefined
): { readonly name: string; readonly toml: string } => {
  if (app === "cloud") return { name: target.flyApp, toml: join(directory, "../cloud/fly.toml") }
  if (app === "mcp") return { name: target.mcpApp, toml: join(directory, "../mcp/fly.toml") }
  throw new Error(`Name the Fly app with --app cloud or --app mcp, not ${app ?? "nothing"}`)
}
