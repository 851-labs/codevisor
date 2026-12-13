import {
  steerSettlementOf,
  turnUsageOf,
  usageLimitsObservation,
  type RuntimeEvent,
  type UsageLimitsObservation
} from "@codevisor/agent-runtime"
import type { CodevisorDatabaseService, OpenAssistantText } from "@codevisor/db"
import { Effect } from "effect"

import {
  closedTexts,
  finalizeAssistantMessage,
  writeTextRewrites,
  type TextRewrite
} from "./assistant-messages.js"
import { writeEventsTogether, type ChatPublisher, type EventWrites } from "./chat-writes.js"
import type { ExecutionAnnotator } from "./execution-annotator.js"
import { isEchoedUserPrompt, objectPayload, writeRuntimeEvent } from "./runtime-events.js"
import { settleSteeredPrompt } from "./steered-prompts.js"
import { usageAfterTurn } from "./turn-usage.js"

type Payload = Readonly<Record<string, unknown>>

export interface ChatPlatform {
  readonly observeUsageLimits: (
    sessionId: string,
    observation: UsageLimitsObservation
  ) => Promise<void>
  readonly parksQuestion: (sessionId: string, payload: Payload) => boolean
  readonly generatedImage: (event: RuntimeEvent) => Promise<RuntimeEvent>
  readonly toolImages: (event: RuntimeEvent, payload: Payload) => Promise<RuntimeEvent>
  readonly finishTurn: (sessionId: string) => Promise<void>
  readonly textRewrites: (
    sessionId: string,
    texts: ReadonlyArray<OpenAssistantText>
  ) => Promise<ReadonlyArray<TextRewrite>>
  readonly accountNeedsSignIn: (sessionId: string, detail: string | undefined) => Promise<void>
  readonly turnEnded: (sessionId: string, event: RuntimeEvent, payload: Payload) => RuntimeEvent
  readonly eventSaved: (sessionId: string, event: RuntimeEvent) => void
  readonly textsClosed: (
    sessionId: string,
    texts: ReadonlyArray<OpenAssistantText>
  ) => Promise<void>
  readonly reportError: (message: string) => void
}

export interface ChatEventContext {
  readonly db: CodevisorDatabaseService
  readonly publisher: ChatPublisher
  readonly serverId: string
  readonly sessionId: string
  readonly platform: ChatPlatform
  readonly annotator: ExecutionAnnotator
}

type Commit = (writes: EventWrites) => void

interface PreparedEvent {
  readonly commit: Commit
  readonly closesTexts?: boolean
}

const nothingToWrite: PreparedEvent = { commit: () => undefined }

export const applyRuntimeEvent = async (
  context: ChatEventContext,
  event: RuntimeEvent,
  saveReceipt?: () => void
): Promise<void> => {
  const { db, publisher, platform, sessionId } = context
  const prepared = await prepareEvent(context, event)
  let closed: ReadonlyArray<OpenAssistantText> = []
  await writeEventsTogether(
    db,
    publisher,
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
  platform.eventSaved(sessionId, event)
  if (closed.length > 0) await platform.textsClosed(sessionId, closed)
}

export interface ReceiptedEvent {
  readonly event: RuntimeEvent
  readonly saveReceipt?: () => void
}

export const applyRuntimeEvents = async (
  context: ChatEventContext,
  events: ReadonlyArray<ReceiptedEvent>
): Promise<void> => {
  for (const { event, saveReceipt } of events) await applyRuntimeEvent(context, event, saveReceipt)
}

const prepareEvent = async (
  context: ChatEventContext,
  event: RuntimeEvent
): Promise<PreparedEvent> => {
  const { platform, serverId, sessionId } = context
  if (isEchoedUserPrompt(event)) return nothingToWrite
  const observation =
    event.kind === "session.updated" ? usageLimitsObservation(event.payload) : undefined
  if (observation !== undefined) {
    await platform.observeUsageLimits(sessionId, observation).catch(() => undefined)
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
  if (event.kind === "session.output" && platform.parksQuestion(sessionId, payload)) {
    return nothingToWrite
  }
  if (event.kind === "session.output") return prepareOutput(context, event, payload)
  if (event.kind === "session.updated" && payload.turnState === "ended") {
    return prepareTurnEnd(context, event, payload)
  }
  return { commit: (writes) => writeRuntimeEvent(writes, serverId, event, sessionId) }
}

const prepareOutput = async (
  { platform, annotator, serverId, sessionId }: ChatEventContext,
  event: RuntimeEvent,
  payload: Payload
): Promise<PreparedEvent> => {
  if (payload.kind === "image_generation") {
    const persisted = await platform.generatedImage(event)
    return {
      closesTexts: true,
      commit: (writes) => writeRuntimeEvent(writes, serverId, persisted, sessionId)
    }
  }
  const output = await platform.toolImages(event, payload)
  const annotated = annotator.annotate(sessionId, output)
  return {
    closesTexts: true,
    commit: (writes) => {
      for (const next of annotated) writeRuntimeEvent(writes, serverId, next, sessionId)
    }
  }
}

const prepareTurnEnd = async (
  { db, platform, annotator, serverId, sessionId }: ChatEventContext,
  event: RuntimeEvent,
  payload: Payload
): Promise<PreparedEvent> => {
  annotator.endSession(sessionId)
  await platform.finishTurn(sessionId)
  const rewrites = await Effect.runPromise(db.listOpenAssistantTexts(sessionId))
    .then((texts) => platform.textRewrites(sessionId, texts))
    .catch((cause: unknown) => {
      platform.reportError(
        `Assistant artifact promotion failed for ${sessionId}: ${messageOf(cause)}`
      )
      return []
    })
  if (payload.stopKind === "authRequired") {
    await platform.accountNeedsSignIn(
      sessionId,
      typeof payload.stopDetail === "string" ? payload.stopDetail : undefined
    )
  }
  const ended = platform.turnEnded(sessionId, event, payload)
  return {
    commit: (writes) => {
      writeTextRewrites(writes, serverId, sessionId, rewrites)
      try {
        finalizeAssistantMessage(writes, serverId, sessionId)
      } catch (cause) {
        platform.reportError(
          `Assistant artifact promotion failed for ${sessionId}: ${messageOf(cause)}`
        )
      }
      writeRuntimeEvent(writes, serverId, ended, sessionId)
    }
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
