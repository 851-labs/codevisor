import { SANDBOX_STATEMENT_VERSION } from "@codevisor/api"
import type { ChatBatchEvent } from "@codevisor/chat-core"
import { jsonRecord } from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import { sandboxConsent } from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Effect } from "effect"

import type { CloudEnv } from "../env.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { sendChatPrompt } from "./chat-prompt-routes.js"
import { enqueuePrompt } from "./chat-prompts.js"
import {
  loadSession,
  sessionEvents,
  type LoadedSession,
  type SessionAccess
} from "./machine-session.js"
import { childMessage, type ChildMessage } from "./managed-child-messages.js"
import {
  advanceWatches,
  pendingSubscriber,
  pendingWatches,
  removeSubscription,
  type ChildWatch
} from "./managed-child-subscriptions.js"
import { assignedChild, assignedSession } from "./runner-agent-assignment.js"

interface Notification {
  readonly promptId: string
  readonly text: string
}

export const mayNotifyParent = ({ kind, payload }: ChatBatchEvent) => {
  if (kind !== "session.output") return kind === "session.updated" || kind === "session.error"
  const output = jsonRecord(payload)
  return output?.sessionUpdate === "question" || output?.role === "user"
}

export const deliverManagedChildEvents = async (
  env: CloudEnv,
  access: SessionAccess,
  revision: number
) => {
  if (!env.sandboxRuntime || !revision) return undefined
  const chatId = await pendingSubscriber(env.DB, access, revision)
  if (!chatId) return undefined

  try {
    return await env.DB.transaction((tx) => deliver(tx, access, { ...access, chatId }))
  } catch (cause) {
    if (cause instanceof SandboxFailure) return undefined
    throw cause
  }
}

const deliver = async (tx: CloudQueries, access: SessionAccess, subscriber: SessionAccess) => {
  await loadSession(tx, subscriber, "update")
  const parent = await assignedSession(tx, subscriber)
  if (parent.session.isArchived || !(await hasConsent(tx, access.userId))) return undefined

  const child = await loadSession(tx, access, "share")
  if (!assignedChild(parent, child) || child.session.isArchived) return undefined

  const pending = await pendingWatches(tx, child)
  const watches = pending.filter(
    ({ subscription }) => subscription.subscriberSessionId === subscriber.chatId
  )
  if (!watches.length) return undefined

  return sendNotifications(tx, parent, await notifications(tx, child, watches))
}

const hasConsent = async (tx: CloudQueries, userId: string) => {
  const [consent] = await tx
    .select({ version: sandboxConsent.statementVersion })
    .from(sandboxConsent)
    .where(eq(sandboxConsent.userId, userId))
    .for("share")
  return consent?.version === SANDBOX_STATEMENT_VERSION
}

const notifications = async (tx: CloudQueries, child: LoadedSession, watches: ChildWatch[]) => {
  const { chatId, revision } = child.chat
  const messages: Notification[] = []
  let cursor = Math.min(...watches.map((watch) => watch.after))
  const active = new Set(watches)
  while (cursor < revision && active.size) {
    const { events } = await sessionEvents(tx, child, cursor)
    if (!events.length) break

    for (const event of events) {
      cursor = event.id
      const message = await childMessage(tx, child, event)
      if (!message) continue
      messages.push(...(await matchingNotifications(tx, active, message, cursor)))
      if (!active.size) break
    }
  }
  await advanceWatches(tx, chatId, [...active], revision)
  return messages
}

const matchingNotifications = async (
  tx: CloudQueries,
  active: Set<ChildWatch>,
  message: ChildMessage,
  revision: number
) => {
  const matches: Notification[] = []
  for (const watch of active) {
    const { subscription, after } = watch
    if (revision <= after || !subscription.events.includes(message.type)) continue

    matches.push({
      promptId: `child-event:${subscription.id}:${revision}`,
      text: message.build(subscription.id).text
    })
    if (!subscription.once) continue
    active.delete(watch)
    await removeSubscription(tx, subscription)
  }
  return matches
}

const sendNotifications = async (
  tx: CloudQueries,
  { chat, cipher }: LoadedSession,
  messages: Notification[]
) => {
  const last = messages.pop()
  if (!last) return undefined

  for (const { promptId, text } of messages)
    await enqueuePrompt(tx, cipher, chat.chatId, promptId, { text, origin: "system" })

  const sent = await Effect.runPromise(
    sendChatPrompt(tx, cipher, chat, last.promptId, { text: last.text, origin: "system" })
  )
  return { chat, revision: sent.revision, command: sent.command }
}
