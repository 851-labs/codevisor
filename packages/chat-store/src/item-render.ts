import type {
  ContextCompactionStatus,
  QuestionOutcome,
  QuestionPresentation,
  TranscriptItem,
  TranscriptPluginSetup,
  TranscriptQuestionInteraction
} from "@codevisor/api"
import {
  sentByAgentFields,
  sentByAgentOf,
  TurnStopKind,
  PluginSetupRequest,
  PluginSetupState,
  QuestionAnswerEntry,
  QuestionSpec,
  TranscriptIOSBuild,
  TranscriptPluginApp
} from "@codevisor/api"
import { Effect, Schema } from "effect"

import { chatAssistantSummary } from "./chat-items.js"
import { parseItemAttachments } from "./chat-output.js"
import type { CardCategory, ChatEntryRow, ChatItemRow, ChatRows } from "./chat-rows.js"
import { jsonRecord, parseJsonRecord, type JsonRecord } from "./event-payloads.js"
import { parseAttribution } from "./prompt-attribution.js"
import { setupQuestionPresentation } from "./setup-questions.js"
import { asksInTranscript } from "./transcript-questions.js"
import { transcriptTextResource } from "./transcript-text.js"

export interface SetupRequestSummary {
  readonly questionId: string
  readonly presentation: QuestionPresentation
  readonly outcome?: QuestionOutcome
}

const questionOutcomes: ReadonlySet<unknown> = new Set<QuestionOutcome>([
  "answered",
  "cancelled",
  "autoResolved",
  "replied"
])

const isQuestionOutcome = (value: unknown): value is QuestionOutcome => questionOutcomes.has(value)

const isQuestionSpecs = Schema.is(Schema.Array(QuestionSpec))

const isQuestionAnswers = Schema.is(Schema.Record(Schema.String, QuestionAnswerEntry))

const isIOSBuild = Schema.is(TranscriptIOSBuild)

const isPluginApp = Schema.is(TranscriptPluginApp)

const isSetupState = Schema.is(PluginSetupState)

const isSetupRequest = Schema.is(PluginSetupRequest)

const cardsIn = (entries: ReadonlyArray<ChatEntryRow>, category: CardCategory) =>
  entries.filter((entry) => entry.category === category)

const payloadsOf = (entries: ReadonlyArray<ChatEntryRow>) =>
  entries.map((entry) => parseJsonRecord(entry.payload))

export const questionSummaries = (
  payloads: ReadonlyArray<JsonRecord | undefined>,
  pendingQuestionId: string | undefined
) => {
  const requests = new Map<string, SetupRequestSummary>()
  const interactions = new Map<string, TranscriptQuestionInteraction>()
  for (const payload of payloads) {
    const request = setupRequestSummary(payload)
    if (request !== undefined) requests.set(request.questionId, request)
    const interaction = questionInteraction(payload, interactions)
    if (interaction !== undefined) interactions.set(interaction.id, interaction)
  }
  return {
    setupRequests: [...requests.values()].map((request) =>
      request.outcome !== undefined || request.questionId === pendingQuestionId
        ? request
        : { ...request, outcome: "cancelled" as const }
    ),
    interactions: [...interactions.values()].map((interaction) =>
      interaction.answer !== undefined || interaction.id === pendingQuestionId
        ? interaction
        : { ...interaction, answer: { outcome: "cancelled" as const } }
    )
  }
}

const setupRequestSummary = (payload: JsonRecord | undefined): SetupRequestSummary | undefined => {
  const questionId = payload?.questionId
  const presentation = setupQuestionPresentation(payload)
  if (typeof questionId !== "string" || presentation === undefined) return undefined
  if (!isQuestionOutcome(payload?.outcome)) return { questionId, presentation }
  return { questionId, presentation, outcome: payload.outcome }
}

const questionInteraction = (
  payload: JsonRecord | undefined,
  known: ReadonlyMap<string, TranscriptQuestionInteraction>
): TranscriptQuestionInteraction | undefined => {
  const id = payload?.questionId
  if (typeof id !== "string" || !asksInTranscript(payload)) return undefined
  const asked = known.get(id) ?? askedInteraction(id, payload)
  if (asked === undefined || !isQuestionOutcome(payload?.outcome)) return asked
  const answers = payload?.answers
  return {
    ...asked,
    answer: isQuestionAnswers(answers)
      ? { outcome: payload.outcome, answers }
      : { outcome: payload.outcome }
  }
}

const askedInteraction = (
  id: string,
  payload: JsonRecord | undefined
): TranscriptQuestionInteraction | undefined => {
  const questions = payload?.questions
  if (!isQuestionSpecs(questions)) return undefined
  const message = typeof payload?.message === "string" ? { message: payload.message } : {}
  return { id, kind: "question", payload: { ...message, questions } }
}

export const pluginSetupOf = (
  payload: JsonRecord | undefined
): TranscriptPluginSetup | undefined => {
  const id = payload?.setupId
  const state = payload?.state
  const request = payload?.request
  if (typeof id !== "string" || !isSetupState(state) || !isSetupRequest(request)) return undefined
  return { id, state, request }
}

export const completedApps = (payloads: ReadonlyArray<JsonRecord | undefined>) => {
  const seen = new Set<string>()
  return payloads
    .flatMap((payload) => {
      const execution = jsonRecord(jsonRecord(payload?._meta)?.codevisorExecution)
      if (payload?.status !== "completed" || execution?.state === "failed") return []
      const apps = execution?.apps
      return Array.isArray(apps) ? apps.filter(isPluginApp) : []
    })
    .filter((app) => {
      if (seen.has(app.viewId)) return false
      seen.add(app.viewId)
      return true
    })
}

const compactionStatuses: ReadonlySet<unknown> = new Set(["started", "completed", "failed"])

const isCompactionStatus = (value: unknown): value is ContextCompactionStatus =>
  compactionStatuses.has(value)

const itemCompaction = (rows: ChatRows, itemId: string, compactions: ReadonlyArray<ChatEntryRow>) =>
  Effect.gen(function* () {
    if (compactions.length === 0) return undefined
    if ((yield* rows.entryCount(itemId)) !== compactions.length) return undefined
    const status = parseJsonRecord(compactions.at(-1)!.payload)?.status
    return isCompactionStatus(status) ? status : undefined
  })

const transcriptOrigin = (origin: string | null): Pick<TranscriptItem, "origin"> =>
  origin === "event" || origin === "fork" ? { origin } : {}

const isTurnStopKind = Schema.is(TurnStopKind)

export const transcriptItemFromRow = (
  chatId: string,
  row: ChatItemRow & { readonly role: "user" | "assistant" },
  text: string,
  planDocument: string | null
): TranscriptItem => {
  const attachments = parseItemAttachments(row.attachments)
  const attribution = parseAttribution(row.attribution)
  return {
    id: row.id,
    sessionId: chatId,
    sequence: row.position,
    role: row.role,
    ...(row.role === "user" && row.messageId !== null ? { messageId: row.messageId } : {}),
    text,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    isGenerating: row.status === "streaming",
    hasDetails: row.hasDetails,
    ...(row.turnId === null ? {} : { turnId: row.turnId }),
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt }),
    ...(row.completedAt === null ? {} : { endedAt: row.completedAt }),
    ...(row.planProposedAt === null ? {} : { planProposedAt: row.planProposedAt }),
    ...(row.planResumedAt === null ? {} : { planResumedAt: row.planResumedAt }),
    ...(row.stopReason === null ? {} : { stopReason: row.stopReason }),
    ...(row.stopDetail === null ? {} : { stopDetail: row.stopDetail }),
    ...(isTurnStopKind(row.stopKind) ? { stopKind: row.stopKind } : {}),
    ...(row.retryable ? { retryable: true } : {}),
    ...(planDocument === null ? {} : { planDocument }),
    ...(attachments === undefined ? {} : { attachments }),
    ...transcriptOrigin(row.origin),
    ...(attribution === undefined ? {} : { attribution }),
    ...sentByAgentFields(
      sentByAgentOf({
        sentByAgentId: row.sentByAgentId,
        sentByAgentMachineId: row.sentByAgentMachineId
      })
    ),
    revision: row.revision
  }
}

const isTranscriptRole = (
  row: ChatItemRow
): row is ChatItemRow & { readonly role: "user" | "assistant" } =>
  row.role === "user" || row.role === "assistant"

export interface RenderableItem {
  readonly item: TranscriptItem
  readonly renderable: boolean
}

export const renderChatItem = (
  rows: ChatRows,
  itemId: string,
  pendingQuestionId: string | undefined
) =>
  Effect.gen(function* () {
    const row = yield* rows.item(itemId)
    if (row === undefined || !isTranscriptRole(row)) return undefined
    const text = ((yield* rows.part(itemId, "text")) ?? "").slice(0, 24_000)
    const plan = (yield* rows.part(itemId, "plan"))?.slice(0, 24_000) ?? null
    const item = transcriptItemFromRow(rows.chatId, row, text, plan)
    const renderable =
      row.status === "streaming" ||
      row.hasDetails ||
      (row.stopReason ?? "").length > 0 ||
      (row.stopDetail ?? "").length > 0 ||
      (row.attachments !== null && row.attachments !== "[]") ||
      text.length > 0 ||
      (plan ?? "").length > 0
    if (row.role !== "assistant") {
      const entryKey = yield* rows.firstEntryKey(itemId, "text")
      if (entryKey === undefined) return { item, renderable }
      const textResource = yield* transcriptTextResource(rows, itemId, entryKey)
      return { item: { ...item, textResource }, renderable }
    }
    const summary = yield* chatAssistantSummary(rows, itemId)
    const cards = yield* rows.cardEntries(itemId)
    const { setupRequests, interactions } = questionSummaries(
      payloadsOf(cardsIn(cards, "question")),
      pendingQuestionId
    )
    const iosBuilds = payloadsOf(cardsIn(cards, "ios_build"))
      .map((payload) => payload?.build)
      .filter(isIOSBuild)
    const pluginSetups = payloadsOf(cardsIn(cards, "plugin_setup")).flatMap(
      (payload) => pluginSetupOf(payload) ?? []
    )
    const apps = completedApps(payloadsOf(cardsIn(cards, "tool")))
    const compaction = yield* itemCompaction(rows, itemId, cardsIn(cards, "compaction"))
    const rendered: TranscriptItem = {
      ...(setupRequests.length === 0 ? {} : { setupRequests }),
      ...(interactions.length === 0 ? {} : { interactions }),
      ...(iosBuilds.length === 0 ? {} : { iosBuilds }),
      ...(pluginSetups.length === 0 ? {} : { pluginSetups }),
      ...(apps.length === 0 ? {} : { apps }),
      ...(compaction === undefined ? {} : { compaction }),
      ...item,
      text: summary.text,
      textResource: summary.textResource,
      planResource: summary.planResource,
      textGeneration: summary.textGeneration,
      textRevision: summary.textRevision,
      textPosition: summary.textPosition,
      ...(summary.planDocument === undefined ? {} : { planDocument: summary.planDocument }),
      ...(summary.messageId === undefined ? {} : { messageId: summary.messageId }),
      ...(summary.phase === undefined ? {} : { phase: summary.phase })
    }
    return { item: rendered, renderable }
  })
