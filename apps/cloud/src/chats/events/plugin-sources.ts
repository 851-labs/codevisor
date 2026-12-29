import type { PluginEventType } from "@codevisor/api"
import type { Client } from "@modelcontextprotocol/client"
import { z } from "zod"

import type { CloudEnv } from "../../env.js"
import { machineEnvironment } from "../../sandboxes/environment.js"
import { SandboxFailure } from "../../sandboxes/errors.js"
import {
  enabledPlugins,
  pluginByName,
  type RunnerPlugin
} from "../../sandboxes/runner-plugins-catalog.js"
import type { SandboxServices } from "../../sandboxes/services.js"
import type { Watch } from "./event-state.js"
import { bundledGithub, pollReleases, releaseTopic, resolveRelease } from "./github-releases.js"

export interface PluginScope {
  readonly env: CloudEnv
  readonly services: SandboxServices
  readonly userId: string
  readonly deviceId: string
  readonly signal: AbortSignal
}

export interface EventBatch {
  readonly events: readonly z.infer<typeof occurrence>[]
  readonly cursor: string | undefined
  readonly nextAt: number | undefined
}

interface Connection {
  readonly client: Client
  readonly meta: Record<string, unknown> | undefined
  readonly check: <V>(value: V) => V
}

const requestMs = 15_000
const pollMs = 30_000
const maxPages = 20
const maxEvents = 50
const streamMs = 120_000
export const leaseMs = (watch: Watch) => (watch.mode === "push" ? streamMs : requestMs) + 5_000

const occurrence = z.object({
  eventId: z.string().min(1).max(1024),
  name: z.string(),
  timestamp: z.string().max(100).optional(),
  data: z.unknown().optional()
})
const page = z.object({
  events: z.array(
    z.object({
      name: z.string().min(1).max(256),
      description: z.string().optional(),
      title: z.string().max(512).optional(),
      inputSchema: z.unknown().optional(),
      payloadSchema: z.unknown().optional(),
      delivery: z.array(z.string())
    })
  ),
  nextCursor: z.string().optional()
})
const reply = z.object({
  events: z.array(occurrence).max(maxEvents),
  cursor: z.string().max(8192).nullish(),
  nextPollMs: z.number().optional(),
  hasMore: z.boolean().optional()
})

export const pluginTopics = async (scope: PluginScope) => {
  const plugins = await availablePlugins(scope)
  const signal = deadline(scope.signal, requestMs)
  const iterator = plugins.values()
  const topics: PluginEventType[] = []
  const discover = async () => {
    for (const plugin of iterator) {
      if (signal.aborted) break
      if (plugin.transport === "stdio") {
        topics.push(releaseTopic(plugin))
        continue
      }
      const listed = await connect(scope, plugin, undefined, signal, (connection) =>
        list(connection, plugin, signal)
      ).catch(() => [])
      topics.push(...listed)
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, plugins.length) }, discover))
  return topics
}

export const pluginTopic = async (
  scope: PluginScope,
  input: {
    plugin: string
    event: string
    accountId?: string | undefined
    arguments?: Record<string, unknown> | undefined
  },
  prepare: boolean
) => {
  const plugin = pluginByName(await availablePlugins(scope), input.plugin)
  const account = resolveAccount(plugin, input.accountId)
  const signal = deadline(scope.signal, requestMs)
  if (plugin.transport === "stdio")
    return resolveRelease(
      { ...scope, signal },
      plugin,
      account,
      input.event,
      input.arguments ?? {},
      prepare
    )
  return connect(scope, plugin, account?.id, signal, async (connection) => {
    const types = await list(connection, plugin, signal)
    const type = types.find((candidate) => candidate.name === input.event)
    if (!type) throw new SandboxFailure(404, "No such Cloud plugin event")
    let args = input.arguments ?? {}
    const schema = type.inputSchema
    if (prepare && schema && typeof schema === "object" && "x-codevisor-prepare" in schema)
      args = await request(
        connection,
        "codevisor/events/prepare",
        { name: type.name, arguments: args },
        signal
      )
    return { type, accountId: account?.id, args }
  })
}

export const runPluginSource = async (
  scope: PluginScope,
  watch: Watch,
  commit: (batch: EventBatch) => Promise<boolean>
) => {
  const { subscription: sub } = watch
  const current = async () => (await availablePlugins(scope)).find((item) => item.id === sub.plugin)
  const plugin = await current()
  if (!plugin) return
  const account = plugin.accounts.find(({ id }) => id === sub.accountId)
  if (sub.accountId && !account) return
  const receive = async (batch: EventBatch) => {
    const active = await current()
    if (!active) return false
    if (
      account &&
      !active.accounts.some(
        ({ id, credential }) => id === account.id && credential.id === account.credential.id
      )
    )
      return false
    return commit(batch)
  }

  const signal = deadline(scope.signal, watch.mode === "push" ? streamMs : requestMs)
  if (plugin.transport === "stdio") {
    if (account) await receive(await pollReleases({ ...scope, signal }, plugin, account, watch))
    return
  }
  const params = { name: sub.event, arguments: sub.arguments, cursor: watch.cursor ?? null }
  await connect(scope, plugin, sub.accountId, signal, async (connection) => {
    if (watch.mode === "push") return stream(connection, params, signal, receive)
    const raw = await request(connection, "events/poll", { ...params, maxEvents }, signal)
    const result = reply.parse(raw)
    const delay = result.hasMore ? 0 : Math.max(1000, result.nextPollMs ?? pollMs)
    const nextAt = scope.services.runtime.clock.now() + delay
    await receive({ events: result.events, cursor: result.cursor ?? undefined, nextAt })
  })
}

const availablePlugins = async ({ services, userId, deviceId }: PluginScope) => {
  const environment = machineEnvironment(services.store, userId)
  const plugins = await enabledPlugins(environment, userId, deviceId)
  return plugins.filter((plugin) => plugin.transport === "http" || bundledGithub(plugin))
}

const resolveAccount = (plugin: RunnerPlugin, requested: string | undefined) => {
  if (!requested) return plugin.accounts[0]
  const byId = plugin.accounts.find(({ id }) => id === requested)
  if (byId) return byId
  const matching = plugin.accounts.filter(
    ({ label }) => label.toLowerCase() === requested.toLowerCase()
  )
  if (matching.length !== 1) throw new SandboxFailure(404, "No unique active plugin account")
  return matching[0]
}

const deadline = (signal: AbortSignal, ms: number) =>
  AbortSignal.any([signal, AbortSignal.timeout(ms)])

const connect = async <T>(
  { env, services, userId }: PluginScope,
  plugin: RunnerPlugin,
  accountId: string | undefined,
  signal: AbortSignal,
  run: (connection: Connection) => Promise<T>
) => {
  const { withPluginClient } = await import("../../sandboxes/runner-plugins-mcp.js")
  try {
    return await withPluginClient(env, services, userId, plugin, accountId, signal, run)
  } catch (cause) {
    if (cause instanceof SandboxFailure) throw cause
    throw new SandboxFailure(502, "The plugin could not provide events")
  }
}

const request = async (
  { client, meta, check }: Connection,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal
) => {
  const body = meta ? { ...params, _meta: meta } : params
  return check(
    await client.request({ method, params: body }, z.looseObject({}), { signal, timeout: streamMs })
  )
}

const list = async (connection: Connection, plugin: RunnerPlugin, signal: AbortSignal) => {
  const topics: PluginEventType[] = []
  if (!connection.client.getServerCapabilities()?.extensions?.["io.modelcontextprotocol/events"])
    return topics
  let cursor: string | undefined
  for (let index = 0; index < maxPages; index++) {
    const params = cursor === undefined ? {} : { cursor }
    const listed = page.parse(await request(connection, "events/list", params, signal))
    for (const event of listed.events) {
      const delivery = event.delivery.filter((mode) => mode === "push" || mode === "poll")
      if (delivery.length)
        topics.push({ ...event, plugin: plugin.id, pluginName: plugin.name, delivery })
    }
    cursor = listed.nextCursor
    if (cursor === undefined) break
  }
  return topics
}

const stream = async (
  connection: Connection,
  params: Record<string, unknown>,
  signal: AbortSignal,
  receive: (batch: EventBatch) => Promise<boolean>
) => {
  const stop = new AbortController()
  const scope = AbortSignal.any([signal, stop.signal])
  let writing = Promise.resolve()
  connection.client.fallbackNotificationHandler = async ({ method, params: raw }) => {
    writing = writing
      .then(async () => {
        if (stop.signal.aborted || !raw) return
        const event = method === "notifications/events/event"
        if (
          !event &&
          method !== "notifications/events/heartbeat" &&
          method !== "notifications/events/active"
        )
          return
        const values = connection.check(raw)
        const cursor = z.string().max(8192).nullish().parse(values.cursor) ?? undefined
        if (!event && !cursor) return
        const events = event ? [occurrence.parse(values)] : []
        if (!(await receive({ events, cursor, nextAt: undefined }))) stop.abort()
      })
      .catch(() => stop.abort())
    await writing
  }
  try {
    await request(connection, "events/stream", params, scope)
  } finally {
    await writing
  }
}
