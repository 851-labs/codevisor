import { SessionSubscription } from "@codevisor/api"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChat, cloudChatSessionState as state } from "@codevisor/cloud-db/schema"
import { and, eq, inArray, like, lt } from "drizzle-orm"
import { Schema } from "effect"

import { loadSession, type LoadedSession, type SessionAccess } from "./machine-session.js"
import { assignedChild, type AssignedSession } from "./runner-agent-assignment.js"

export interface ChildWatch {
  readonly subscription: SessionSubscription
  readonly after: number
}

const prefix = "child-subscription:"
const subscriptionKeys = like(state.stateKey, prefix + "%")
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(SessionSubscription))

export const addSubscription = async (
  tx: CloudQueries,
  { chat, cipher }: LoadedSession,
  subscription: SessionSubscription
) => {
  const stateKey = prefix + subscription.id
  const sealed = await cipher.seal(address(chat.chatId, stateKey), JSON.stringify(subscription))
  await tx.insert(state).values({ chatId: chat.chatId, stateKey, revision: chat.revision, sealed })
}

export const heldSubscriptions = async (
  tx: CloudQueries,
  parent: AssignedSession,
  id?: string
): Promise<SessionSubscription[]> => {
  const { chat, cipher, workspaceId } = parent
  const records = await tx
    .select({ watch: state })
    .from(state)
    .innerJoin(cloudChat, eq(state.chatId, cloudChat.chatId))
    .where(
      and(
        eq(cloudChat.userId, chat.userId),
        eq(cloudChat.deviceId, chat.deviceId),
        eq(cloudChat.workspaceId, workspaceId),
        id === undefined ? subscriptionKeys : eq(state.stateKey, prefix + id)
      )
    )

  const held: SessionSubscription[] = []
  const children = new Map<string, LoadedSession>()
  for (const { watch } of records) {
    const subscription = await openSubscription(cipher, watch)
    if (subscription.subscriberSessionId !== chat.chatId) continue

    const chatId = watch.chatId
    const child =
      children.get(chatId) ?? (await loadSession(tx, { ...chat, chatId, cipher }, "share"))
    children.set(chatId, child)
    if (assignedChild(parent, child) && !child.session.isArchived) held.push(subscription)
  }
  return held.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export const removeSubscription = async (tx: CloudQueries, subscription: SessionSubscription) => {
  const [deleted] = await tx
    .delete(state)
    .where(
      and(
        eq(state.chatId, subscription.targetSessionId),
        eq(state.stateKey, prefix + subscription.id)
      )
    )
    .returning({ key: state.stateKey })
  return !!deleted
}

export const pendingSubscriber = async (
  db: CloudQueries,
  { chatId, cipher }: SessionAccess,
  revision: number
): Promise<string | undefined> => {
  const [row] = await pendingRows(db, chatId, revision).limit(1)
  if (!row) return undefined
  return (await openSubscription(cipher, row)).subscriberSessionId
}

export const pendingWatches = async (
  tx: CloudQueries,
  { chat, cipher }: LoadedSession
): Promise<ChildWatch[]> => {
  const records = await pendingRows(tx, chat.chatId, chat.revision)
  return Promise.all(
    records.map(async (row) => ({
      subscription: await openSubscription(cipher, row),
      after: row.revision
    }))
  )
}

const pendingRows = (db: CloudQueries, chatId: string, revision: number) =>
  db
    .select()
    .from(state)
    .where(and(eq(state.chatId, chatId), subscriptionKeys, lt(state.revision, revision)))

export const advanceWatches = async (
  tx: CloudQueries,
  chatId: string,
  watches: readonly ChildWatch[],
  revision: number
) => {
  if (!watches.length) return
  const keys = watches.map(({ subscription }) => prefix + subscription.id)
  await tx
    .update(state)
    .set({ revision })
    .where(and(eq(state.chatId, chatId), inArray(state.stateKey, keys)))
}

const address = (chatId: string, key: string) => chatAddress(chatId, "child-events", key)

const openSubscription = async (cipher: ChatCipher, row: typeof state.$inferSelect) => {
  const subscription = decode(await cipher.open(address(row.chatId, row.stateKey), row.sealed))
  if (subscription.targetSessionId !== row.chatId || prefix + subscription.id !== row.stateKey)
    throw new Error("Invalid child event subscription")
  return subscription
}
