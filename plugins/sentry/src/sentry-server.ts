import {
  accountCheckRequest,
  accountRemoveRequest,
  type Clock,
  errorResult,
  eventsExtension,
  eventsPollRequest,
  eventsStreamRequest,
  type EventType,
  eventTypeNamed,
  forbiddenError,
  registerEventTypes,
  registerResources,
  registerSkills,
  skillCatalog,
  type SkillDefinition,
  skillsExtension,
  systemClock,
  unsupportedDeliveryError
} from "@codevisor/plugin-kit"
import { ProtocolError, Server } from "@modelcontextprotocol/server"

import {
  missingSentryAccount,
  rejectedSentrySignIn,
  requireSentryAccount,
  sentryAccount
} from "./sentry-account.js"
import { type Fetch, SentryApiError, sentryCloudHosts, type SentryHosts } from "./sentry-api.js"
import { checkSentryAccount, type SentryAccountReply } from "./sentry-check.js"
import { sentryIssueEventTypes } from "./sentry-event-catalog.js"
import { createSentryFeeds, type SentryFeeds } from "./sentry-feeds.js"
import { callSentryTool } from "./sentry-mcp.js"
import { sentrySkill } from "./sentry-skill.js"
import { isSentryTool, sentryTools } from "./sentry-tool-catalog.js"

export interface SentryServerOptions {
  fetch?: Fetch
  clock?: Clock
  hosts?: SentryHosts
}

export interface SentryPlugin {
  name: string
  eventTypes: ReadonlyArray<EventType>
  skill: SkillDefinition
  extensions?: Record<string, unknown>
  accountReply?: SentryAccountReply
  register?: (server: Server, feeds: SentryFeeds) => void
}

export const sentryPollingPlugin: SentryPlugin = {
  name: "sentry",
  eventTypes: sentryIssueEventTypes,
  skill: sentrySkill
}

export const createSentryServer = (
  options: SentryServerOptions = {},
  plugin: SentryPlugin = sentryPollingPlugin
): Server => {
  const fetcher = options.fetch ?? fetch
  const hosts = options.hosts ?? sentryCloudHosts
  const server = new Server(
    { name: plugin.name, version: "1.0.0" },
    { capabilities: capabilitiesOf(plugin) }
  )

  const feeds = createSentryFeeds({ fetch: fetcher, hosts, clock: options.clock ?? systemClock })
  const skills = skillCatalog([plugin.skill])
  registerTools(server, fetcher, hosts)
  registerEvents(server, plugin.eventTypes, feeds)
  registerAccountHooks(server, (meta) =>
    checkSentryAccount(fetcher, hosts, meta, plugin.accountReply)
  )
  registerResources(server, skills.resources)
  registerSkills(server, skills)
  plugin.register?.(server, feeds)
  return server
}

const capabilitiesOf = (plugin: SentryPlugin) => ({
  tools: {},
  resources: {},
  extensions: {
    [eventsExtension]: { listChanged: false },
    [skillsExtension]: {},
    ...plugin.extensions
  }
})

const registerTools = (server: Server, fetcher: Fetch, hosts: SentryHosts): void => {
  server.setRequestHandler("tools/list", () => ({ tools: [...sentryTools] }))
  server.setRequestHandler("tools/call", (request, ctx) => {
    const account = sentryAccount(ctx.mcpReq._meta)
    if (account === undefined) return errorResult(missingSentryAccount)
    if (!isSentryTool(request.params.name))
      return errorResult(`Unknown tool: ${request.params.name}`)

    return callSentryTool(
      fetcher,
      hosts.mcpUrl,
      account.accessToken,
      request.params.name,
      request.params.arguments ?? {}
    )
  })
}

const registerEvents = (
  server: Server,
  eventTypes: ReadonlyArray<EventType>,
  feeds: SentryFeeds
): void => {
  registerEventTypes(server, eventTypes)
  server.setRequestHandler(eventsPollRequest.method, eventsPollRequest, (params) => {
    eventTypeNamed(eventTypes, params.name)
    throw unsupportedDeliveryError("poll")
  })
  server.setRequestHandler(eventsStreamRequest.method, eventsStreamRequest, (params, ctx) => {
    eventTypeNamed(eventTypes, params.name)
    const account = requireSentryAccount(ctx.mcpReq._meta)

    return feeds.open(params, account, ctx).catch(rethrowAsProtocolError)
  })
}

const registerAccountHooks = (
  server: Server,
  check: (meta: Record<string, unknown> | undefined) => Promise<Record<string, unknown>>
): void => {
  server.setRequestHandler(accountCheckRequest.method, accountCheckRequest, (_params, ctx) =>
    check(ctx.mcpReq._meta)
  )
  server.setRequestHandler(accountRemoveRequest.method, accountRemoveRequest, () => ({}))
}

const rethrowAsProtocolError = (error: unknown): never => {
  if (!(error instanceof SentryApiError)) throw error
  if (error.status === unauthorized) throw forbiddenError(rejectedSentrySignIn)

  throw new ProtocolError(upstreamErrorCode, "UpstreamError", {
    status: error.status,
    reason: error.message
  })
}

const unauthorized = 401
const upstreamErrorCode = -32603
