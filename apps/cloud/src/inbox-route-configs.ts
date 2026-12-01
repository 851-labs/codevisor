import type { CloudEnv } from "./env.js"

export interface InboxRouteConfig {
  readonly config: Readonly<Record<string, string>> | undefined
  readonly unavailable: string
}

export const inboxRouteConfig = (env: CloudEnv, route: string): InboxRouteConfig | undefined =>
  routes.get(route)?.(env)

export const LINEAR_WEBHOOKS_OFF =
  "Linear webhooks are turned off on this Codevisor Cloud: LINEAR_WEBHOOK_SECRET isn't set"

export const SENTRY_WEBHOOKS_OFF =
  "Sentry webhooks are turned off on this Codevisor Cloud: SENTRY_WEBHOOK_SECRET isn't set"

const routes: ReadonlyMap<string, (env: CloudEnv) => InboxRouteConfig> = new Map([
  [
    "linear",
    (env: CloudEnv) => ({
      config: env.LINEAR_WEBHOOK_SECRET ? {} : undefined,
      unavailable: LINEAR_WEBHOOKS_OFF
    })
  ],
  [
    "sentry",
    (env: CloudEnv) => ({
      config: env.SENTRY_WEBHOOK_SECRET ? {} : undefined,
      unavailable: SENTRY_WEBHOOKS_OFF
    })
  ]
])
