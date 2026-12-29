import { QuestionPayload, type SessionEventType, type SessionSummary } from "@codevisor/api"
import {
  attribute,
  erroredMessage,
  turnEndedMessage,
  userMessageMessage,
  waitingForUserMessage,
  type SessionEventMessage
} from "@codevisor/chat-core/session-event-messages"
import {
  chatAssistantSummary,
  endsTurn,
  jsonRecord,
  readTranscriptText,
  stringField,
  type JsonRecord
} from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChatEvent } from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Effect, Schema } from "effect"

import { decodeAttention } from "./chat-attention.js"
import type { LoadedSession, sessionEvents } from "./machine-session.js"
import { postgresChatRows } from "./postgres-chat-rows.js"

type StoredEvent = Awaited<ReturnType<typeof sessionEvents>>["events"][number]

export interface ChildMessage {
  readonly type: SessionEventType
  readonly build: (subscriptionId: string) => SessionEventMessage
}

const isQuestion = Schema.is(QuestionPayload)

export const childMessage = async (
  tx: CloudQueries,
  child: LoadedSession,
  event: StoredEvent
): Promise<ChildMessage | undefined> => {
  const payload = jsonRecord(event.payload)
  if (!payload) return undefined

  if (event.kind === "session.error") {
    const error = stringField(payload, "message") ?? ""
    return { type: "errored", build: (id) => erroredMessage(child.session, error, id) }
  }
  if (event.kind === "session.output") return outputMessage(child.session, payload)
  if (!endsTurn(event.kind, payload) || payload.stopKind === "pausedForUpdate") return undefined
  return finishedTurn(tx, child, event.id, payload)
}

const outputMessage = (target: SessionSummary, payload: JsonRecord): ChildMessage | undefined => {
  if (isQuestion(payload)) {
    const approval = payload.questions.length && payload.questions.every((q) => q.isApproval)
    const kind = approval ? "approval" : "question"
    return {
      type: "waiting_for_user",
      build: (id) => waitingForUserMessage(target, kind, payload, id)
    }
  }

  if (payload.role !== "user" || typeof payload.text !== "string") return undefined
  if (payload.origin === "event") return jobMessage(target, payload, payload.text)
  if (payload.origin !== undefined || payload.sentByAgentId !== undefined) return undefined
  return subscribedMessage("user_message", userMessageMessage(target, payload.text).text)
}

const jobMessage = (target: SessionSummary, payload: JsonRecord, text: string) => {
  const messageId = stringField(payload, "messageId")
  const header = text.split("\n", 1)[0] ?? ""
  const job = messageId?.startsWith("job-") && header.includes(' type="execution.job_finished"')
  const task = messageId?.startsWith("exec-") && header.includes(' type="exec.task_finished"')
  if (!job && !task) return undefined
  if (!header.startsWith("<codevisor-event ") || !header.includes(` agentId="${target.id}"`))
    return undefined
  return subscribedMessage("job_finished", text)
}

const subscribedMessage = (type: SessionEventType, text: string): ChildMessage => ({
  type,
  build: (id) => ({ text: text.replace(">\n", ` subscriptionId="${attribute(id)}">\n`) })
})

const finishedTurn = async (
  tx: CloudQueries,
  child: LoadedSession,
  revision: number,
  payload: JsonRecord
): Promise<ChildMessage> => {
  const { chat, session } = child
  const reply = await turnReply(tx, child, revision)
  if (reply.hasPlan && decodeAttention(chat.attention).state.pendingPlanApproval)
    return {
      type: "waiting_for_user",
      build: (id) => waitingForUserMessage(session, "planApproval", undefined, id)
    }

  const end = {
    finalText: reply.text,
    stopReason: stringField(payload, "stopReason"),
    usageLimitDetail:
      payload.stopKind === "usageLimit" ? stringField(payload, "stopDetail") : undefined
  }
  return { type: "turn_ended", build: (id) => turnEndedMessage(session, end, id) }
}

const turnReply = async (tx: CloudQueries, { chat, cipher }: LoadedSession, revision: number) => {
  const event = cloudChatEvent
  const [link] = await tx
    .select({ itemId: event.chatItemId })
    .from(event)
    .where(and(eq(event.chatId, chat.chatId), eq(event.revision, revision)))
  const itemId = link?.itemId
  if (!itemId) return { text: "", hasPlan: false }

  const rows = postgresChatRows(tx, cipher, chat)
  const summary = await Effect.runPromise(chatAssistantSummary(rows, itemId))
  const key = summary.textResource?.entryKey
  let text = summary.text
  if (key !== undefined) text = await Effect.runPromise(readTranscriptText(rows, itemId, key))
  return { text: text.trim(), hasPlan: !!summary.planDocument }
}
