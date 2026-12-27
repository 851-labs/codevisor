import { readFileSync } from "node:fs"
import { join } from "node:path"

import { z } from "zod"

import { PRODUCTION, type Target } from "./model.js"

const BaseConfig = z.looseObject({
  routes: z.array(z.object({ pattern: z.string(), custom_domain: z.literal(true) })).min(1),
  compatibility_date: z.string(),
  compatibility_flags: z.array(z.string()),
  migrations: z.array(z.unknown()),
  vars: z.record(z.string(), z.string())
})

type BaseConfig = z.infer<typeof BaseConfig>

export const baseConfig = (directory: string): BaseConfig =>
  BaseConfig.parse(JSON.parse(readFileSync(join(directory, "wrangler.jsonc"), "utf8")))

export const realtimeConfig = (
  base: BaseConfig,
  target: Target,
  vars: Readonly<Record<string, string>>
): Record<string, unknown> =>
  onlyFor(target, {
    ...base,
    r2_buckets: [
      {
        binding: "SANDBOX_ARCHIVES",
        bucket_name:
          target.host === PRODUCTION.host
            ? "codevisor-sandbox-archives"
            : "codevisor-sandbox-archives-rehearsal"
      }
    ],
    name: target.script,
    routes: customDomains(base, target).map((pattern) => ({ pattern, custom_domain: true })),
    workers_dev: false,
    vars: {
      ...Object.fromEntries(
        Object.entries(base.vars).map(([name, value]) => [name, onTarget(value, target)])
      ),
      ...vars,
      FORWARD_UNMATCHED_TO: `https://${target.flyOrigin}`,
      CLOUD_URL: `https://${target.flyOrigin}`,
      ...(base.vars["FORWARD_MCP_TO"] === undefined
        ? {}
        : { FORWARD_MCP_TO: `https://${target.mcpOrigin}` })
    }
  })

export const customDomains = (base: BaseConfig, target: Target): string[] =>
  base.routes.map((route) => {
    const host = target.hostnames[route.pattern]
    if (host === undefined) throw new Error(`No ${target.host} counterpart for ${route.pattern}`)
    return host
  })

const onTarget = (value: string, target: Target): string =>
  Object.entries(target.hostnames).reduce(
    (text, [production, mapped]) => text.replaceAll(`//${production}`, `//${mapped}`),
    value
  )

export const standInConfig = (
  base: BaseConfig,
  target: Target,
  vars: Readonly<Record<string, string>>
): Record<string, unknown> =>
  onlyFor(target, {
    name: target.script,
    main: "ops/rehearsal/stand-in.ts",
    compatibility_date: base.compatibility_date,
    compatibility_flags: base.compatibility_flags,
    routes: [{ pattern: target.host, custom_domain: true }],
    workers_dev: false,
    triggers: { crons: ["*/15 * * * *"] },
    durable_objects: {
      bindings: [
        { name: "USER_HUB", class_name: "UserHub" },
        { name: "AUTH_RATE_LIMITER", class_name: "AuthRateLimiter" },
        { name: "REALTIME_DIRECTORY", class_name: "RealtimeDirectory" }
      ]
    },
    migrations: base.migrations,
    version_metadata: { binding: "CF_VERSION_METADATA" },
    observability: { enabled: true },
    vars: {
      ...vars,
      CLOUD_URL: `https://${target.flyOrigin}`,
      HOOKS_BASE_URL: `https://${target.host}/hooks`
    }
  })

export const flyConfig = (toml: string, target: Target, app: string): string => {
  if (target.host === PRODUCTION.host) {
    if (!new RegExp(`^app = "${app}"$`, "m").test(toml)) {
      throw new Error(`The production Fly config doesn't name ${app}; refusing`)
    }
    return toml
  }
  const mapped = Object.entries(target.hostnames).reduce(
    (text, [production, rehearsal]) => text.replaceAll(`//${production}`, `//${rehearsal}`),
    toml
      .replace(/^app = .*$/m, `app = "${app}"`)
      .replaceAll(`//${PRODUCTION.flyOrigin}`, `//${target.flyOrigin}`)
      .replaceAll(`//${PRODUCTION.mcpOrigin}`, `//${target.mcpOrigin}`)
      .replace(/^SCHEDULED_WORK = .*$/m, 'SCHEDULED_WORK = "off"')
  )
  refuseProductionNames(target, mapped)
  return mapped
}

const onlyFor = (target: Target, config: Record<string, unknown>): Record<string, unknown> => {
  refuseProductionNames(target, JSON.stringify(config))
  return config
}

const refuseProductionNames = (target: Target, text: string): void => {
  if (target.host !== PRODUCTION.host) {
    const production = [
      ...Object.keys(PRODUCTION.hostnames),
      PRODUCTION.apiHost,
      `"${PRODUCTION.script}"`,
      `"${PRODUCTION.mcpApp}"`,
      PRODUCTION.flyOrigin,
      PRODUCTION.mcpOrigin
    ]
    for (const name of production) {
      if (text.includes(name)) {
        throw new Error(`The ${target.host} deploy config mentions production's ${name}; refusing`)
      }
    }
  }
}
