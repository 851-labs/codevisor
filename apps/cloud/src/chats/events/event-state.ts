import { PluginEventRecord, PluginEventSubscription } from "@codevisor/api"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChat, cloudChatSessionState as state } from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Schema } from "effect"

import type { SessionAccess } from "../machine-session.js"

export const subscriptionKey = "plugin-subscriptions"
export const eventPromptPrefix = "plugin-event:"
const previewLimit = 50
const previewBytes = 2 * 1024 * 1024

const Watch = Schema.Struct({
  subscription: PluginEventSubscription,
  mode: Schema.Literals(["clock", "poll", "push"]),
  payloadSchema: Schema.optional(Schema.Unknown),
  cursor: Schema.optional(Schema.String),
  nextAt: Schema.Number,
  deliveries: Schema.Array(Schema.Number)
})

export type Watch = typeof Watch.Type

const EventState = Schema.Struct({
  watches: Schema.Array(Watch),
  pending: Schema.Array(Schema.String)
})

export type EventState = typeof EventState.Type

type Chat = Pick<SessionAccess, "chatId" | "cipher">

const recentKey = "plugin-recent"
const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(EventState))
const decodeRecent = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(PluginEventRecord))
)
const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(PluginEventRecord))

export const eventStore = (tx: CloudQueries, { chatId, cipher }: Chat) => {
  const matches = (key: string) => and(eq(state.chatId, chatId), eq(state.stateKey, key))
  const read = async (key: string) => {
    const [row] = await tx.select({ sealed: state.sealed }).from(state).where(matches(key))
    if (!row) return undefined
    return cipher.open(address(chatId, key), row.sealed)
  }
  const write = async (stateKey: string, value: unknown) => {
    const sealed = await cipher.seal(address(chatId, stateKey), JSON.stringify(value))
    await tx
      .insert(state)
      .values({ chatId, stateKey, revision: 1, sealed })
      .onConflictDoUpdate({ target: [state.chatId, state.stateKey], set: { sealed } })
  }
  const load = async (): Promise<EventState> => {
    const raw = await read(subscriptionKey)
    if (!raw) return { watches: [], pending: [] }
    return decodeState(raw)
  }
  const save = async (events: EventState) => {
    if (events.watches.length || events.pending.length) return write(subscriptionKey, events)
    await tx.delete(state).where(matches(subscriptionKey))
  }
  const recent = async () => decodeRecent((await read(recentKey)) ?? "[]")
  const remember = async (records: readonly PluginEventRecord[]) => {
    const history = new Map<string, PluginEventRecord>()
    let remaining = previewBytes
    for (const record of [...records.toReversed(), ...(await recent())]) {
      if (history.has(record.id)) continue
      const bytes = Buffer.byteLength(JSON.stringify(record))
      if (bytes > remaining) continue
      remaining -= bytes
      history.set(record.id, record)
      if (history.size === previewLimit) break
    }
    await write(recentKey, [...history.values()])
  }
  const delivered = async (id: string) => {
    const raw = await read(eventPromptPrefix + id)
    if (raw) return decodeEvent(raw)
    return undefined
  }
  const record = (event: PluginEventRecord) => write(eventPromptPrefix + event.id, event)
  return { load, save, recent, remember, delivered, record }
}

export type EventStore = ReturnType<typeof eventStore>

export const acknowledgeEvent = async (
  db: CloudQueries,
  chatId: string,
  cipher: ChatCipher,
  promptId: string
) => {
  if (!promptId.startsWith(eventPromptPrefix)) return
  await db.transaction(async (tx) => {
    await tx
      .select({ id: cloudChat.chatId })
      .from(cloudChat)
      .where(eq(cloudChat.chatId, chatId))
      .for("update")
    const store = eventStore(tx, { chatId, cipher })
    const events = await store.load()
    const pending = events.pending.filter((id) => id !== promptId)
    if (pending.length === events.pending.length) return
    await store.save({ watches: events.watches, pending })
  })
}

const address = (chatId: string, key: string) => chatAddress(chatId, "plugin-events", key)
