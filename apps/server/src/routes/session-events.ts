import {
  routedEventSink,
  steerSettlementOf,
  turnUsageOf,
  usageLimitsObservation,
  type RoutedEventSink,
  type RuntimeEvent,
  type UsageLimitsObservation
} from "@codevisor/agent-runtime"
import type { AttachmentRef } from "@codevisor/api"
import type { CodevisorDatabaseService, OpenAssistantText } from "@codevisor/db"

import { writeEventsTogether, type EventWrites } from "../event-writes.js"
import { usageLimitsKey } from "../infra/usage-limits-cache.js"
import { run, type CodevisorServerServices, type EventFanout } from "../server-context.js"
import { parksQuestionForUpdate, withUpdatePauseStop } from "../update-pauses.js"
import {
  captureAssistantTexts,
  closedTexts,
  finalizeAssistantMessage,
  prepareTextRewrites,
  writeTextRewrites
} from "./assistant-artifacts.js"
import { ExecutionAnnotator } from "./execution-annotator.js"
import { persistGeneratedImage } from "./generated-images.js"
import { echoesHiddenPrompt } from "./hidden-prompt-titles.js"
import { settleSteeredPrompt } from "./prompt-steering.js"
import { persistToolImages, toolImageCandidates } from "./tool-images.js"
import { reportTurnFailure, turnFailureOf } from "./turn-failure-reports.js"
import { usageAfterTurn } from "./turn-usage.js"

const executionAnnotators = new WeakMap<CodevisorServerServices, ExecutionAnnotator>()

const executionAnnotator = (services: CodevisorServerServices): ExecutionAnnotator => {
  let annotator = executionAnnotators.get(services)
  if (annotator === undefined) {
    annotator = new ExecutionAnnotator()
    executionAnnotators.set(services, annotator)
  }
  return annotator
}

const observeUsageLimits = async (
  services: CodevisorServerServices,
  sessionId: string,
  observation: UsageLimitsObservation
): Promise<void> => {
  const cache = services.usageLimits
  if (cache === undefined) return
  const session = await run(services.db.getSessionSummary(sessionId))
  cache.observe(
    usageLimitsKey(session.harnessId, session.harnessAccountId),
    observation.limits,
    observation.partial
  )
}

export interface SessionEventContext {
  readonly services: CodevisorServerServices
  readonly fanout: EventFanout
  readonly serverId: string
  readonly sessionId: string
}

export const sessionEventSink = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string
): RoutedEventSink =>
  routedEventSink(sessionId, (event) =>
    saveSessionEvent({ services, fanout, serverId, sessionId }, event)
  )

type Commit = (writes: EventWrites) => void

export const saveSessionEvent = async (
  context: SessionEventContext,
  event: RuntimeEvent,
  saveReceipt?: () => void
): Promise<void> => {
  const { services, fanout, sessionId } = context
  const failure = turnFailureOf(event)
  const prepared = await prepareSessionEvent(context, event)
  let closed: ReadonlyArray<OpenAssistantText> = []
  await writeEventsTogether(
    services.db,
    fanout,
    (writes) => {
      if (prepared.closesTexts !== true) {
        prepared.commit(writes)
        return
      }
      const before = writes.read(writes.db.listOpenAssistantTexts(sessionId))
      prepared.commit(writes)
      if (before.length === 0) return
      closed = closedTexts(before, writes.read(writes.db.listOpenAssistantTexts(sessionId)))
      if (closed.length > 0) writes.read(writes.db.markTextCapturesPending(closed))
    },
    saveReceipt
  )
  if (failure !== undefined) void reportTurnFailure(services.db, sessionId, failure)
  if (closed.length > 0) {
    await captureAssistantTexts(services, fanout, context.serverId, sessionId, closed)
  }
}

interface PreparedEvent {
  readonly commit: Commit
  readonly closesTexts?: boolean
}

const nothingToWrite: PreparedEvent = { commit: () => undefined }

const prepareSessionEvent = async (
  context: SessionEventContext,
  event: RuntimeEvent
): Promise<PreparedEvent> => {
  const { services, serverId, sessionId } = context
  if (isEchoedUserPrompt(event)) return nothingToWrite
  const observation =
    event.kind === "session.updated" ? usageLimitsObservation(event.payload) : undefined
  if (observation !== undefined) {
    await observeUsageLimits(services, sessionId, observation).catch(() => undefined)
    return nothingToWrite
  }
  const turnTokens = event.kind === "session.updated" ? turnUsageOf(event.payload) : undefined
  if (turnTokens !== undefined) {
    return {
      commit: (writes) => {
        const payload = usageAfterTurn(writes, sessionId, turnTokens)
        writeRuntimeEvent(writes, serverId, { ...event, payload }, sessionId)
      }
    }
  }
  const steer = event.kind === "session.updated" ? steerSettlementOf(event.payload) : undefined
  if (steer !== undefined) {
    return { commit: (writes) => settleSteeredPrompt(writes, serverId, sessionId, steer) }
  }
  const payload = objectPayload(event.payload)
  if (event.kind === "session.output" && parksQuestionForUpdate(services, sessionId, payload)) {
    return nothingToWrite
  }
  if (event.kind === "session.output") return prepareOutput(context, event, payload)
  if (event.kind === "session.updated" && payload.turnState === "ended") {
    return prepareTurnEnd(context, event, payload)
  }
  return { commit: (writes) => writeRuntimeEvent(writes, serverId, event, sessionId) }
}

const prepareOutput = async (
  { services, serverId, sessionId }: SessionEventContext,
  event: RuntimeEvent,
  payload: Readonly<Record<string, unknown>>
): Promise<PreparedEvent> => {
  if (payload.kind === "image_generation") {
    const persisted = await persistGeneratedImage(services, event)
    return {
      closesTexts: true,
      commit: (writes) => writeRuntimeEvent(writes, serverId, persisted, sessionId)
    }
  }
  const images = toolImageCandidates(payload)
  let output = event
  if (images.size > 0) output = await persistToolImages(services, event, payload, images)
  const annotated = executionAnnotator(services).annotate(sessionId, output)
  return {
    closesTexts: true,
    commit: (writes) => {
      for (const next of annotated) writeRuntimeEvent(writes, serverId, next, sessionId)
    }
  }
}

const prepareTurnEnd = async (
  { services, serverId, sessionId }: SessionEventContext,
  event: RuntimeEvent,
  payload: Readonly<Record<string, unknown>>
): Promise<PreparedEvent> => {
  executionAnnotator(services).endSession(sessionId)
  await services.mcp?.finishTurn(sessionId).catch((cause: unknown) => {
    console.error(`Browser tab cleanup failed for ${sessionId}: ${messageOf(cause)}`)
  })
  const rewrites = await run(services.db.listOpenAssistantTexts(sessionId))
    .then((texts) => prepareTextRewrites(services, sessionId, texts))
    .catch((cause: unknown) => {
      console.error(`Assistant artifact promotion failed for ${sessionId}: ${messageOf(cause)}`)
      return []
    })
  if (payload.stopKind === "authRequired") {
    const session = await run(services.db.getSessionSummary(sessionId))
    if (session.harnessAccountId !== undefined) {
      await services.auth?.markAccountExpired(
        session.harnessAccountId,
        typeof payload.stopDetail === "string" ? payload.stopDetail : undefined
      )
    }
  }
  const ended = withUpdatePauseStop(services, sessionId, event, payload)
  return {
    commit: (writes) => {
      writeTextRewrites(writes, serverId, sessionId, rewrites)
      try {
        finalizeAssistantMessage(writes, serverId, sessionId)
      } catch (cause) {
        console.error(`Assistant artifact promotion failed for ${sessionId}: ${messageOf(cause)}`)
      }
      writeRuntimeEvent(writes, serverId, ended, sessionId)
    }
  }
}

export const materializeRuntimeEvent = (
  db: CodevisorDatabaseService,
  fanout: EventFanout,
  serverId: string,
  event: RuntimeEvent,
  subjectId: string
): Promise<void> =>
  writeEventsTogether(db, fanout, (writes) => writeRuntimeEvent(writes, serverId, event, subjectId))

export const writeRuntimeEvent = (
  writes: EventWrites,
  serverId: string,
  event: RuntimeEvent,
  subjectId: string
): void => {
  const payload = objectPayload(event.payload)
  const harnessTitle =
    event.kind === "session.updated" &&
    payload.sessionUpdate === "session_info_update" &&
    typeof payload.title === "string"
      ? payload.title.trim()
      : undefined
  if (harnessTitle !== undefined && harnessTitle.length > 0) {
    if (echoesHiddenPrompt(writes, subjectId, harnessTitle)) return
    const updated = writes.read(writes.db.updateSessionTitleFromHarness(subjectId, harnessTitle))
    if (updated !== undefined) writes.append("session.updated", subjectId, updated)
    return
  }
  writes.append(event.kind, subjectId, { ...payload, serverId })
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const conversationRoles = new Set(["user", "assistant", "system"])

const isConversationPayload = (
  payload: unknown
): payload is {
  readonly role: "user" | "assistant" | "system"
  readonly text: string
  readonly messageId?: string
  readonly attachments?: ReadonlyArray<AttachmentRef>
} =>
  typeof payload === "object" &&
  payload !== null &&
  "role" in payload &&
  "text" in payload &&
  conversationRoles.has(String(payload.role)) &&
  typeof payload.text === "string" &&
  (!("messageId" in payload) || typeof payload.messageId === "string") &&
  (!("attachments" in payload) || Array.isArray(payload.attachments))

const conversationPayload = (
  payload: unknown
):
  | {
      readonly role: "user" | "assistant" | "system"
      readonly text: string
      readonly messageId?: string
      readonly attachments?: ReadonlyArray<AttachmentRef>
    }
  | undefined => {
  if (isConversationPayload(payload)) {
    return payload
  }
  if (!isRecord(payload) || typeof payload.sessionUpdate !== "string") {
    return undefined
  }
  if (typeof payload.parentToolCallId === "string") {
    return undefined
  }
  const text = textFromRawContent(payload.content)
  if (text === undefined) {
    return undefined
  }
  switch (payload.sessionUpdate) {
    case "user_message_chunk":
      return {
        role: "user",
        text,
        ...(typeof payload.messageId === "string" ? { messageId: payload.messageId } : {})
      }
    case "agent_message_chunk":
      return {
        role: "assistant",
        text,
        ...(typeof payload.messageId === "string" ? { messageId: payload.messageId } : {})
      }
    default:
      return undefined
  }
}

const isEchoedUserPrompt = (event: RuntimeEvent): boolean =>
  conversationPayload(event.payload)?.role === "user" &&
  objectPayload(event.payload).origin !== "event"

const textFromRawContent = (content: unknown): string | undefined =>
  isRecord(content) && content.type === "text" && typeof content.text === "string"
    ? content.text
    : undefined

const objectPayload = (payload: unknown): Record<string, unknown> =>
  isRecord(payload) ? payload : { value: payload }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
