import { createHash } from "node:crypto"

import type { PluginEventRecord, PluginEventSubscription } from "@codevisor/api"
import { attribute, REPORT_LIMIT } from "@codevisor/chat-core/session-event-messages"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChatPrompt } from "@codevisor/cloud-db/schema"
import { and, eq, inArray } from "drizzle-orm"
import { Effect } from "effect"

import {
  dispatchNextPrompt,
  enqueuePrompt,
  publishQueue,
  type PromptCommand
} from "../chat-prompts.js"
import { renderTouchedItems } from "../chat-render.js"
import { saveTurnState } from "../chat-routes.js"
import type { LoadedSession } from "../machine-session.js"
import { postgresChatRows } from "../postgres-chat-rows.js"
import { eventPromptPrefix, type EventState, type EventStore, type Watch } from "./event-state.js"
import { eventFilter } from "./filters.js"
import type { EventBatch } from "./plugin-sources.js"

const dayMs = 86_400_000
const dailyLimit = 200

export interface EventTarget extends LoadedSession {
  readonly tx: CloudQueries
  readonly store: EventStore
  readonly paused: boolean
  readonly now: number
}

export const ingest = async (
  target: EventTarget,
  state: EventState,
  watch: Watch,
  batch: EventBatch
): Promise<EventState> => {
  const { store, now } = target
  const { subscription } = watch
  const { matches } = eventFilter(subscription.filter, watch.payloadSchema)
  const events = records(subscription, batch, now)
  const deliveries = watch.deliveries.filter((time) => time > now - dayMs)
  const pending = [...state.pending]
  let updated: Watch | undefined = {
    ...watch,
    deliveries,
    cursor: batch.cursor ?? watch.cursor,
    nextAt: batch.nextAt ?? watch.nextAt
  }

  if (events.length) await store.remember(events)
  for (const event of events) {
    if (!matches(event) || (await store.delivered(event.id))) continue
    if (deliveries.length >= dailyLimit) {
      const pausedReason = `Paused after ${dailyLimit} events in a day`
      updated = { ...watch, subscription: { ...subscription, pausedReason } }
      break
    }
    pending.push(await enqueue(target, subscription, event))
    deliveries.push(now)
    if (subscription.once) {
      updated = undefined
      break
    }
  }
  if (watch.mode === "clock" && batch.nextAt === undefined) updated = undefined
  const watches = state.watches.flatMap((item) => {
    if (item.subscription.id !== subscription.id) return [item]
    return updated ? [updated] : []
  })
  return { ...state, watches, pending }
}

export const deliver = async (target: EventTarget, before: EventState, state: EventState) => {
  const { tx, chat, cipher, paused, store } = target
  const added = state.pending.length > before.pending.length
  const pending = await remaining(target, state.pending)
  if (!pending.length) {
    if (before !== state || state.pending.length)
      await store.save({ watches: state.watches, pending })
    return undefined
  }

  const rows = postgresChatRows(tx, cipher, chat)
  const turn = { turnLive: chat.turnLive, livePromptId: chat.livePromptId }
  let command: PromptCommand | undefined
  if (!paused && !chat.turnLive && !chat.livePromptId)
    command = await Effect.runPromise(dispatchNextPrompt(tx, cipher, rows, turn, chat.deviceId))

  const dispatched = command && !chat.livePromptId
  if (dispatched) await saveTurnState(tx, chat.chatId, turn)
  if (added && !dispatched) await publishQueue(tx, cipher, rows, turn, chat.deviceId)
  if (added || dispatched) await Effect.runPromise(renderTouchedItems(tx, cipher, rows))

  if (before !== state || pending.length !== state.pending.length)
    await store.save({ watches: state.watches, pending })

  if (!added && !command) return undefined
  return { command, revision: rows.revision() }
}

const remaining = async ({ tx, chat }: EventTarget, pending: readonly string[]) => {
  if (!pending.length) return []
  const table = cloudChatPrompt
  const rows = await tx
    .select({ id: table.promptId })
    .from(table)
    .where(and(eq(table.chatId, chat.chatId), inArray(table.promptId, pending)))
  return rows.map(({ id }) => id)
}

const records = (
  sub: PluginEventSubscription,
  batch: EventBatch,
  now: number
): PluginEventRecord[] => {
  const receivedAt = new Date(now).toISOString()
  return batch.events
    .filter(({ name }) => name === sub.event)
    .map((entry) => ({
      id: createHash("sha256")
        .update(JSON.stringify([sub.id, entry.eventId]))
        .digest("hex"),
      plugin: sub.plugin,
      accountId: sub.accountId,
      event: sub.event,
      sourceEventId: entry.eventId,
      occurredAt: entry.timestamp ?? receivedAt,
      receivedAt,
      data: entry.data ?? {}
    }))
}

const enqueue = async (
  { tx, chat, cipher, store }: EventTarget,
  sub: PluginEventSubscription,
  event: PluginEventRecord
) => {
  const promptId = eventPromptPrefix + event.id
  await store.record(event)
  await enqueuePrompt(tx, cipher, chat.chatId, promptId, {
    text: message(sub, event),
    origin: "system"
  })
  return promptId
}

const message = (sub: PluginEventSubscription, event: PluginEventRecord) => {
  const attributes = {
    plugin: sub.pluginName,
    pluginId: sub.plugin,
    event: sub.event,
    eventTitle: sub.eventTitle,
    account: sub.accountId,
    label: sub.label,
    symbol: sub.symbolName,
    subscriptionId: sub.id,
    note: sub.note,
    eventId: event.id,
    occurredAt: event.occurredAt
  }
  const header = Object.entries(attributes).flatMap(([key, value]) =>
    value === undefined ? [] : [`${key}="${attribute(value)}"`]
  )
  const payload = JSON.stringify(event.data ?? null)
  const body = [
    `${sub.pluginName} ${sub.event} matched "${sub.note ?? sub.explained}".`,
    payload.length <= REPORT_LIMIT ? payload : payload.slice(0, REPORT_LIMIT) + "… (truncated)",
    `Full payload: events.get({ eventId: "${event.id}" }).`
  ]
    .join("\n")
    .replaceAll("</", "<\\/")
  return [
    `<codevisor-event type="plugin.event" ${header.join(" ")}>`,
    body,
    "</codevisor-event>"
  ].join("\n")
}
