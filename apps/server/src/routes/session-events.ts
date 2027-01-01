import {
  routedEventSink,
  type RoutedEventSink,
  type RuntimeEvent,
  type UsageLimitsObservation
} from "@codevisor/agent-runtime"
import {
  applyRuntimeEvent,
  writeRuntimeEvent,
  type ChatEventContext,
  type ChatPlatform
} from "@codevisor/chat-core"
import { endsTurn } from "@codevisor/chat-store"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { Effect } from "effect"

import { usageLimitsKey } from "../infra/usage-limits-cache.js"
import { run, type CodevisorServerServices, type EventFanout } from "../server-context.js"
import { asRecord } from "../unknown-values.js"
import { parksQuestionForUpdate, withUpdatePauseStop } from "../update-pauses.js"
import { captureAssistantTexts, prepareTextRewrites } from "./assistant-artifacts.js"
import { ExecutionAnnotator } from "./execution-annotator.js"
import { persistGeneratedImage } from "./generated-images.js"
import { macChatStore } from "./mac-chat-store.js"
import { followAgentModeChange } from "./session-mode-choices.js"
import { persistToolImages, toolImageCandidates } from "./tool-images.js"
import { reportTurnFailure, turnFailureOf } from "./turn-failure-reports.js"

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

const machinePlatform = ({ services, fanout, serverId }: SessionEventContext): ChatPlatform => ({
  observeUsageLimits: (sessionId, observation) =>
    observeUsageLimits(services, sessionId, observation),
  parksQuestion: (sessionId, payload) => parksQuestionForUpdate(services, sessionId, payload),
  generatedImage: (event) => persistGeneratedImage(services, event),
  toolImages: async (event, payload) => {
    const images = toolImageCandidates(payload)
    if (images.size === 0) return event
    return persistToolImages(services, event, payload, images)
  },
  annotate: (sessionId, event) => executionAnnotator(services).annotate(sessionId, event),
  turnEnding: (sessionId) => executionAnnotator(services).endSession(sessionId),
  finishTurn: async (sessionId) => {
    await services.mcp?.finishTurn(sessionId).catch((cause: unknown) => {
      console.error(`Browser tab cleanup failed for ${sessionId}: ${messageOf(cause)}`)
    })
  },
  textRewrites: (sessionId, texts) => prepareTextRewrites(services, sessionId, texts),
  accountNeedsSignIn: async (sessionId, detail) => {
    const session = await run(services.db.getSessionSummary(sessionId))
    if (session.harnessAccountId !== undefined) {
      await services.auth?.markAccountExpired(session.harnessAccountId, detail)
    }
  },
  turnEnded: (sessionId, event, payload) =>
    withUpdatePauseStop(services, sessionId, event, payload),
  eventSaved: (sessionId, event) => {
    if (endsTurn(event.kind, asRecord(event.payload))) services.sandboxes?.checkpoint?.()
    const failure = turnFailureOf(event)
    if (failure !== undefined) void reportTurnFailure(services.db, sessionId, failure)
  },
  textsClosed: (sessionId, texts) =>
    captureAssistantTexts(services, fanout, serverId, sessionId, texts),
  reportError: (message) => {
    console.error(message)
  }
})

const chatEventContext = (context: SessionEventContext): ChatEventContext => ({
  store: macChatStore(context.services.db, context.fanout, context.sessionId),
  serverId: context.serverId,
  sessionId: context.sessionId,
  platform: machinePlatform(context)
})

export const sessionEventSink = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string
): RoutedEventSink =>
  routedEventSink(sessionId, (event) =>
    saveSessionEvent({ services, fanout, serverId, sessionId }, event)
  )

export const saveSessionEvent = (
  context: SessionEventContext,
  event: RuntimeEvent,
  saveReceipt?: () => void
): Promise<void> =>
  applyRuntimeEvent(
    chatEventContext(context),
    event,
    saveReceipt === undefined ? undefined : Effect.sync(saveReceipt)
  ).then(() => followAgentModeChange(context.services, context.fanout, context.sessionId, event))

export const materializeRuntimeEvent = (
  db: CodevisorDatabaseService,
  fanout: EventFanout,
  serverId: string,
  event: RuntimeEvent,
  subjectId: string
): Promise<void> =>
  macChatStore(db, fanout, subjectId).together((writes) =>
    writeRuntimeEvent(writes, serverId, event)
  )

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
