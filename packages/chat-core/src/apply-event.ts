import {
  steerSettlementOf,
  turnUsageOf,
  usageLimitsObservation,
  type RuntimeEvent,
  type UsageLimitsObservation
} from "@codevisor/agent-runtime/events"
import { Effect } from "effect"

import {
  closedTexts,
  finalizeAssistantMessage,
  writeTextRewrites,
  type TextRewrite
} from "./assistant-messages.js"
import type { ChatStore, ChatWrites, OpenAssistantText } from "./chat-writes.js"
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
  readonly annotate: (sessionId: string, event: RuntimeEvent) => ReadonlyArray<RuntimeEvent>
  readonly turnEnding: (sessionId: string) => void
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

export const noPlatformWork: ChatPlatform = {
  observeUsageLimits: async () => undefined,
  parksQuestion: () => false,
  generatedImage: async (event) => event,
  toolImages: async (event) => event,
  annotate: (_sessionId, event) => [event],
  turnEnding: () => undefined,
  finishTurn: async () => undefined,
  textRewrites: async () => [],
  accountNeedsSignIn: async () => undefined,
  turnEnded: (_sessionId, event) => event,
  eventSaved: () => undefined,
  textsClosed: async () => undefined,
  reportError: () => undefined
}

export interface ChatEventContext {
  readonly store: ChatStore
  readonly serverId: string
  readonly sessionId: string
  readonly platform: ChatPlatform
}

type Commit = (writes: ChatWrites) => Effect.Effect<void>

interface PreparedEvent {
  readonly commit: Commit
  readonly closesTexts?: boolean
}

const nothingToWrite: PreparedEvent = { commit: () => Effect.void }

export const applyRuntimeEvent = async (
  context: ChatEventContext,
  event: RuntimeEvent,
  saveReceipt?: Effect.Effect<void>
): Promise<void> => {
  const { store, platform, sessionId } = context
  const prepared = await prepareEvent(context, event)
  const closed = await store.together(
    (writes) =>
      Effect.gen(function* () {
        if (prepared.closesTexts !== true) {
          yield* prepared.commit(writes)
          return []
        }
        const before = yield* writes.openAssistantTexts
        yield* prepared.commit(writes)
        if (before.length === 0) return []
        const nowClosed = closedTexts(before, yield* writes.openAssistantTexts)
        if (nowClosed.length > 0) yield* writes.markTextCapturesPending(nowClosed)
        return nowClosed
      }),
    saveReceipt
  )
  platform.eventSaved(sessionId, event)
  if (closed.length > 0) await platform.textsClosed(sessionId, closed)
}

export interface ReceiptedEvent {
  readonly event: RuntimeEvent
  readonly saveReceipt?: Effect.Effect<void>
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
      commit: (writes) =>
        Effect.flatMap(usageAfterTurn(writes, turnTokens), (payload) =>
          writeRuntimeEvent(writes, serverId, { ...event, payload })
        )
    }
  }
  const steer = event.kind === "session.updated" ? steerSettlementOf(event.payload) : undefined
  if (steer !== undefined) {
    return { commit: (writes) => settleSteeredPrompt(writes, serverId, steer) }
  }
  const payload = objectPayload(event.payload)
  if (event.kind === "session.output" && platform.parksQuestion(sessionId, payload)) {
    return nothingToWrite
  }
  if (event.kind === "session.output") return prepareOutput(context, event, payload)
  if (event.kind === "session.updated" && payload.turnState === "ended") {
    return prepareTurnEnd(context, event, payload)
  }
  return { commit: (writes) => writeRuntimeEvent(writes, serverId, event) }
}

const prepareOutput = async (
  { platform, serverId, sessionId }: ChatEventContext,
  event: RuntimeEvent,
  payload: Payload
): Promise<PreparedEvent> => {
  if (payload.kind === "image_generation") {
    const persisted = await platform.generatedImage(event)
    return {
      closesTexts: true,
      commit: (writes) => writeRuntimeEvent(writes, serverId, persisted)
    }
  }
  const output = await platform.toolImages(event, payload)
  const annotated = platform.annotate(sessionId, output)
  return {
    closesTexts: true,
    commit: (writes) =>
      Effect.forEach(annotated, (next) => writeRuntimeEvent(writes, serverId, next), {
        discard: true
      })
  }
}

const prepareTurnEnd = async (
  { store, platform, serverId, sessionId }: ChatEventContext,
  event: RuntimeEvent,
  payload: Payload
): Promise<PreparedEvent> => {
  platform.turnEnding(sessionId)
  await platform.finishTurn(sessionId)
  const rewrites = await Effect.runPromise(store.openAssistantTexts)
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
    commit: (writes) =>
      Effect.gen(function* () {
        yield* writeTextRewrites(writes, serverId, rewrites)
        yield* Effect.catchDefect(finalizeAssistantMessage(writes, serverId), (cause) =>
          Effect.sync(() => {
            platform.reportError(
              `Assistant artifact promotion failed for ${sessionId}: ${messageOf(cause)}`
            )
            return false
          })
        )
        yield* writeRuntimeEvent(writes, serverId, ended)
      })
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
