import type { PluginEventType } from "@codevisor/api"
import { z } from "zod"

import type { CloudEnv } from "../../env.js"
import { SandboxFailure } from "../../sandboxes/errors.js"
import { parseStoredSandbox } from "../../sandboxes/records.js"
import { runnerHost } from "../../sandboxes/runner-setup.js"
import { sandboxServices } from "../../sandboxes/services.js"
import { requireConsent } from "../../sandboxes/settings-routes.js"
import { assignedWorkspace, loadSession, type SessionAccess } from "../machine-session.js"
import { assertOpenAgent } from "../runner-agent-archive.js"
import { assignedSession } from "../runner-agent-assignment.js"
import { clockEventTypes, isClock, prepareClock } from "./clock.js"
import { eventStore, type EventStore, type Watch } from "./event-state.js"
import { eventFilter } from "./filters.js"
import { pluginTopic, pluginTopics, type PluginScope } from "./plugin-sources.js"

const identifier = z.string().trim().min(1).max(256)
const topic = {
  plugin: identifier,
  event: identifier,
  accountId: identifier.optional(),
  filter: z.string().max(2000).optional()
}
const sessionId = z.uuid().optional()
const subscribe = z.strictObject({
  action: z.literal("subscribe"),
  sessionId,
  ...topic,
  arguments: z.record(z.string(), z.unknown()).optional(),
  note: z.string().max(2000).optional(),
  once: z.boolean().optional(),
  createdBy: z.enum(["agent", "user"]).optional()
})
const operation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("topics"), query: z.string().max(256).optional() }),
  z.strictObject({ action: z.literal("subscriptions"), sessionId }),
  z.strictObject({ action: z.literal("unsubscribe"), subscriptionId: z.uuid() }),
  z.strictObject({ action: z.literal("get"), eventId: identifier }),
  z.strictObject({ action: z.literal("preview"), ...topic }),
  subscribe
])

type Operation = z.infer<typeof operation>
type TopicRequest = Extract<Operation, { action: "preview" | "subscribe" }>
type Subscribe = z.infer<typeof subscribe>
const maxSubscriptions = 64

export const managedEvents = async (
  env: CloudEnv,
  access: SessionAccess,
  raw: unknown,
  signal: AbortSignal
) => {
  const parsed = operation.safeParse(raw)
  if (!parsed.success) throw new SandboxFailure(400, "Invalid event request")
  const input = parsed.data
  if ("sessionId" in input && input.sessionId && input.sessionId !== access.chatId)
    throw new SandboxFailure(403, "Events belong to this chat")

  const services = sandboxServices(env)
  await requireConsent(services, access.userId)
  const scope: PluginScope = {
    env,
    services,
    userId: access.userId,
    deviceId: access.deviceId,
    signal
  }
  const current = await authorizedStore(env, access, false, (store) => read(store, input))
  if (current) return current

  signal.throwIfAborted()
  if (input.action === "topics") return topics(scope, input.query)
  if (input.action === "unsubscribe")
    return authorizedStore(env, access, true, (store) => remove(store, input.subscriptionId))
  if (input.action !== "subscribe" && input.action !== "preview")
    throw new SandboxFailure(404, "Event not found")

  const found = await resolveTopic(scope, input)
  if (input.action === "preview")
    return authorizedStore(env, access, false, (store) => preview(store, found, input.filter))
  const watch = newWatch(access.chatId, input, found, services.runtime.clock.now())
  return authorizedStore(env, access, true, (store) => add(store, watch))
}

const authorizedStore = <T>(
  env: CloudEnv,
  access: SessionAccess,
  write: boolean,
  work: (store: EventStore) => Promise<T>
) =>
  env.DB.transaction(async (tx) => {
    if (write) await loadSession(tx, access, "update")
    const { session, workspaceId } = await assignedSession(tx, access)
    assertOpenAgent(session)
    const placement = await assignedWorkspace(tx, access.userId, access.deviceId, workspaceId)
    if (!placement) throw inactive()
    const sandbox = parseStoredSandbox(placement.record)
    if (sandbox.power || !runnerHost(sandbox, sandbox.platform)) throw inactive()
    return work(eventStore(tx, access))
  })

const inactive = () => new SandboxFailure(403, "The managed chat is inactive")

const read = async (store: EventStore, input: Operation) => {
  if (input.action === "get")
    return (
      (await store.delivered(input.eventId)) ??
      (await store.recent()).find((row) => row.id === input.eventId)
    )
  if (input.action === "subscriptions")
    return { subscriptions: (await store.load()).watches.map(({ subscription }) => subscription) }
  return undefined
}

const topics = async (scope: PluginScope, query = "") => {
  const needle = query.toLowerCase().trim()
  const types = [...clockEventTypes, ...(await pluginTopics(scope))]
  return {
    types: types.filter((type) =>
      [type.plugin, type.pluginName, type.name, type.description ?? ""].some((value) =>
        value.toLowerCase().includes(needle)
      )
    )
  }
}

interface Topic {
  readonly type: PluginEventType
  readonly accountId: string | undefined
  readonly args: Record<string, unknown>
}

const resolveTopic = async (scope: PluginScope, input: TopicRequest): Promise<Topic> => {
  if (!isClock(input.plugin)) return pluginTopic(scope, input, input.action === "subscribe")
  const type = clockEventTypes.find(({ name }) => name === input.event)
  if (!type || input.accountId) throw new SandboxFailure(400, "Invalid Clock event")
  return { type, args: {}, accountId: undefined }
}

const newWatch = (
  chatId: string,
  input: Subscribe,
  { type, args, accountId }: Topic,
  now: number
): Watch => {
  const filter = input.filter?.trim()
  const compiled = eventFilter(filter, type.payloadSchema)
  let clock: ReturnType<typeof prepareClock> | undefined
  if (isClock(type.plugin)) clock = prepareClock(input.event, input.arguments ?? {}, now)
  let explained = clock?.explained ?? compiled.explained
  if (clock && filter) explained += ", when " + compiled.explained

  return {
    mode: modeOf(type),
    subscription: {
      id: crypto.randomUUID(),
      sessionId: chatId,
      plugin: type.plugin,
      pluginName: type.pluginName,
      accountId,
      event: type.name,
      eventTitle: type.title,
      arguments: clock?.arguments ?? args,
      ...(clock && { symbolName: "clock", label: clock.label, firesAt: clock.firesAt }),
      filter: filter || undefined,
      explained,
      note: input.note,
      once: !!clock?.firesAt || !!input.once,
      createdBy: input.createdBy ?? "agent",
      createdAt: new Date(now).toISOString()
    },
    deliveries: [],
    nextAt: clock?.nextAt ?? now,
    payloadSchema: type.payloadSchema
  }
}

const modeOf = (type: PluginEventType) => {
  if (isClock(type.plugin)) return "clock"
  return type.delivery.includes("poll") ? "poll" : "push"
}

const add = async (store: EventStore, watch: Watch) => {
  const state = await store.load()
  if (state.watches.length >= maxSubscriptions)
    throw new SandboxFailure(409, "Remove an event subscription before adding another")
  await store.save({ ...state, watches: [...state.watches, watch] })
  return watch.subscription
}

const remove = async (store: EventStore, id: string) => {
  const state = await store.load()
  const watches = state.watches.filter(({ subscription }) => subscription.id !== id)
  const removed = watches.length !== state.watches.length
  if (removed) await store.save({ ...state, watches })
  return { removed }
}

const preview = async (store: EventStore, { type, accountId }: Topic, expression?: string) => {
  const { matches, explained } = eventFilter(expression, type.payloadSchema)
  const events = (await store.recent()).filter(
    (event) =>
      event.plugin === type.plugin && event.event === type.name && event.accountId === accountId
  )
  const matched = events.filter(matches).map(({ id, occurredAt }) => ({ eventId: id, occurredAt }))
  return { explained, scanned: events.length, matched }
}
