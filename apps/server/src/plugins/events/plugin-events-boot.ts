import type { McpManager } from "@codevisor/mcp"

import type { SessionEventOutbox } from "../../routes/session-event-outbox.js"
import {
  appendAndPublish,
  HttpFailure,
  swallowError,
  type CodevisorServerServices,
  type EventFanout
} from "../../server-context.js"
import { type AccountContext, pluginKeyOf } from "../accounts/plugin-accounts.js"
import type { PluginPlatform } from "../plugin-platform.js"
import { makeClockEventSource } from "./clock-event-source.js"
import { cloudInboxApi } from "./cloud-inbox-api.js"
import type { EventMachine } from "./plugin-departure-messages.js"
import type { PluginEventConnections } from "./plugin-event-connections.js"
import type { PluginEventIngest } from "./plugin-event-ingest.js"
import { makePluginEventIngress, type PluginEventIngress } from "./plugin-event-ingress.js"
import type { EventTimers } from "./plugin-event-sources.js"
import { makePluginEventWebhooks } from "./plugin-event-webhooks.js"
import { makePluginEvents, type PluginEvents } from "./plugin-events.js"

export const startPluginEvents = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  outbox: SessionEventOutbox,
  machine: EventMachine
): PluginEvents | undefined => {
  if (services.mcp === undefined) return undefined
  const connections = mcpEventConnections(services.mcp)
  const platform = services.pluginPlatform
  const ingress = platformIngress(platform, connections)
  const webhooks = platformWebhooks(services, platform, connections)
  const events = makePluginEvents({
    db: services.db,
    connections,
    outbox,
    machine,
    now: Date.now,
    timers: systemEventTimers,
    builtins: [makeClockEventSource({ now: Date.now, timeZone: localTimeZone() })],
    onSubscriptionsChanged: (sessionId) => publishSubscriptionsChanged(services, fanout, sessionId),
    ...(ingress === undefined ? {} : { ingress }),
    ...(webhooks === undefined ? {} : { webhooks }),
    ...(platform === undefined ? {} : accountHooks(platform))
  })
  void events.start().catch(swallowError)
  return events
}

const publishSubscriptionsChanged = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  sessionId: string
): void => {
  void appendAndPublish(services.db, fanout, "plugin.subscriptions.updated", subscriptionsSubject, {
    sessionId
  }).catch(swallowError)
}

const subscriptionsSubject = "plugin-event-subscriptions"

const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

export const mcpEventConnections = (mcp: McpManager): PluginEventConnections => ({
  servers: () => mcp.list(),
  connection: (serverId) => mcp.pluginConnection(serverId),
  subscribeConnections: (listener) => mcp.subscribeConnections(listener),
  subscribeLifecycle: (listener) => mcp.subscribeServerLifecycle(listener)
})

const platformIngress = (
  platform: PluginPlatform | undefined,
  connections: PluginEventConnections
): PluginEventIngress | undefined => {
  const request = platform?.cloudRequest
  if (platform?.inbox === undefined || request === undefined) return undefined
  const ingress = makePluginEventIngress({
    connections,
    inboxes: cloudInboxApi(request),
    pluginKey: pluginKeyOf,
    deviceId: platform.deviceId,
    githubRoute: async (inboxId, serverId, accountId, repos) => {
      const token = (await platform.accounts.context(serverId, accountId))?.accessToken
      if (!token) return undefined
      await request("PUT", `/api/machine/inboxes/${encodeURIComponent(inboxId)}/routes/github`, {
        token,
        repos
      })
      return {}
    },
    routeKeys: async (serverId, accountId) =>
      accountRouteKeys(await platform.accounts.context(serverId, accountId))
  })
  platform.inbox.onWebhook((webhook) => ingress.deliver(webhook))
  platform.onAccountRemoving((serverId, accountId) =>
    signOutOfPlugin(connections, ingress, serverId, accountId)
  )
  return ingress
}

const accountRouteKeys = (account: AccountContext | undefined): ReadonlyArray<string> => {
  if (account?.routeKeys !== undefined) return account.routeKeys

  const key = account?.routeKey ?? account?.identity
  return key === undefined ? [] : [key]
}

export const signOutOfPlugin = async (
  connections: PluginEventConnections,
  ingress: PluginEventIngress,
  serverId: string,
  accountId: string
): Promise<void> => {
  const connection = await connections.connection(serverId).catch(() => undefined)
  await connection?.request(accountRemoveMethod, {}, { accountId }).catch(() => undefined)
  await ingress.forget(serverId, accountId)
}

const accountRemoveMethod = "codevisor/account/remove"

const platformWebhooks = (
  services: CodevisorServerServices,
  platform: PluginPlatform | undefined,
  connections: PluginEventConnections
) => {
  const request = platform?.cloudRequest
  const inbox = platform?.inbox
  if (platform === undefined || inbox === undefined || request === undefined) return undefined
  return (ingest: PluginEventIngest) => {
    const webhooks = makePluginEventWebhooks({
      db: services.db,
      connections,
      inboxes: cloudInboxApi(request),
      ingest,
      timers: systemEventTimers,
      deviceId: platform.deviceId,
      pluginKey: pluginKeyOf,
      now: Date.now
    })
    inbox.onWebhook((webhook) => webhooks.receive(webhook))
    return webhooks
  }
}

const accountHooks = (platform: PluginPlatform) => ({
  resolveAccount: async (serverId: string, requested?: string) => {
    const choices = await platform.accounts.choices(serverId).catch(() => [])
    if (requested !== undefined) return choiceMatching(choices, requested)
    return choices[0]?.id
  },
  accountLabel: async (serverId: string, accountId: string) =>
    (await platform.accounts.choices(serverId).catch(() => [])).find(
      (choice) => choice.id === accountId
    )?.label
})

const choiceMatching = (
  choices: ReadonlyArray<{ readonly id: string; readonly label: string }>,
  requested: string
): string => {
  const wanted = requested.trim().toLowerCase()
  const match = choices.find(
    (choice) => choice.id === requested || choice.label.toLowerCase() === wanted
  )
  if (match === undefined)
    throw new HttpFailure(
      404,
      `No account "${requested}". Accounts: ${choices.map((choice) => choice.label).join(", ")}`
    )
  return match.id
}

/* v8 ignore start */
export const systemEventTimers: EventTimers = {
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason)
      const handle = setTimeout(() => {
        signal.removeEventListener("abort", abort)
        resolve()
      }, ms)
      handle.unref?.()
      const abort = () => {
        clearTimeout(handle)
        reject(signal.reason)
      }
      signal.addEventListener("abort", abort, { once: true })
    })
}
/* v8 ignore stop */
