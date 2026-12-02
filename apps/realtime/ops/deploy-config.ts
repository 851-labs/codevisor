import { readFileSync } from "node:fs"
import { join } from "node:path"

import { z } from "zod"

import { PRODUCTION, type Target } from "./model.js"

const BaseConfig = z.looseObject({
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
    name: target.script,
    routes: [{ pattern: target.host, custom_domain: true }],
    workers_dev: false,
    vars: {
      ...base.vars,
      ...vars,
      FORWARD_UNMATCHED_TO: `https://${target.flyOrigin}`,
      CLOUD_URL: `https://${target.flyOrigin}`,
      HOOKS_BASE_URL: `https://${target.host}/hooks`
    }
  })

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

const onlyFor = (target: Target, config: Record<string, unknown>): Record<string, unknown> => {
  const text = JSON.stringify(config)
  if (target.host !== PRODUCTION.host) {
    for (const name of [PRODUCTION.host, `"${PRODUCTION.script}"`, PRODUCTION.flyOrigin]) {
      if (text.includes(name)) {
        throw new Error(`The ${target.host} deploy config mentions production's ${name}; refusing`)
      }
    }
  }
  return config
}
