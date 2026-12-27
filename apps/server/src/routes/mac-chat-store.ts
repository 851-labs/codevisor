import type { EventEnvelope, SessionSummary } from "@codevisor/api"
import type { ChatStore, ChatWrites } from "@codevisor/chat-core"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { Effect } from "effect"

export interface ChatPublisher {
  readonly publish: (event: EventEnvelope) => Effect.Effect<void>
}

const attentionKinds: ReadonlySet<EventEnvelope["kind"]> = new Set([
  "session.output",
  "session.updated",
  "session.error",
  "session.queue.updated",
  "session.authRequired",
  "bot.message"
])

const sessionAttentionSignature = (session: SessionSummary): string =>
  JSON.stringify([
    session.latestAttentionSequence,
    session.lastSeenAttentionSequence,
    session.unreadCount,
    session.hasUnreadError,
    session.actionRequired,
    session.actionRequiredKind,
    session.pendingPlanApproval,
    session.lastTurnFailure,
    session.latestBotMessage,
    session.sidebarState,
    session.sidebarStateChangedAt,
    session.workingStartedAt
  ])

const appendWithAttention = (
  db: CodevisorDatabaseService,
  kind: EventEnvelope["kind"],
  subjectId: string,
  payload: unknown
): readonly [EventEnvelope, ...Array<EventEnvelope>] => {
  const before = attentionKinds.has(kind)
    ? Effect.runSync(db.getSessionSummary(subjectId))
    : undefined
  const event = Effect.runSync(db.appendEvent(kind, subjectId, payload))
  if (before === undefined) return [event]
  const after = Effect.runSync(db.getSessionSummary(subjectId))
  if (sessionAttentionSignature(before) === sessionAttentionSignature(after)) return [event]
  return [event, Effect.runSync(db.appendEvent("session.attention.updated", subjectId, after))]
}

const macWrites = (
  db: CodevisorDatabaseService,
  sessionId: string,
  appended: Array<EventEnvelope>
): ChatWrites => ({
  append: (kind, payload) =>
    Effect.sync(() => {
      appended.push(...appendWithAttention(db, kind, sessionId, payload))
    }),
  recentTranscript: (limit) =>
    Effect.orDie(
      Effect.map(db.getTranscriptPage(sessionId, undefined, limit), (page) => page.items)
    ),
  fileMetadata: (fileId) => Effect.orDie(db.getFileMetadata(fileId)),
  openAssistantTexts: Effect.orDie(db.listOpenAssistantTexts(sessionId)),
  markTextCapturesPending: (texts) => Effect.orDie(db.markTextCapturesPending(texts)),
  assistantText: (itemId, entryKey) => Effect.orDie(db.readAssistantText(itemId, entryKey)),
  titleFromHarness: (title) => Effect.orDie(db.updateSessionTitleFromHarness(sessionId, title)),
  usage: Effect.orDie(Effect.map(db.getSessionSummary(sessionId), (session) => session.usage)),
  visiblePromptQueue: Effect.orDie(db.listVisiblePromptQueue(sessionId)),
  releaseSteeredPrompts: (steerId) =>
    Effect.asVoid(Effect.orDie(db.releaseSteeredPromptQueueItems(sessionId, steerId))),
  takeSteeredPrompt: (steerId) => Effect.orDie(db.takeSteeredPromptQueueItem(sessionId, steerId)),
  completePrompt: (promptId) =>
    Effect.asVoid(Effect.orDie(db.completePromptQueueItem(sessionId, promptId)))
})

export const macChatStore = (
  db: CodevisorDatabaseService,
  publisher: ChatPublisher,
  sessionId: string
): ChatStore => ({
  openAssistantTexts: Effect.orDie(db.listOpenAssistantTexts(sessionId)),
  together: async (write, alsoWrite) => {
    const appended: Array<EventEnvelope> = []
    const result = await Effect.runPromise(
      db.writeTogether(() =>
        Effect.runSync(
          Effect.tap(write(macWrites(db, sessionId, appended)), () => alsoWrite ?? Effect.void)
        )
      )
    )
    for (const event of appended) await Effect.runPromise(publisher.publish(event))
    return result
  }
})

export const appendAndPublish = async (
  db: CodevisorDatabaseService,
  publisher: ChatPublisher,
  kind: EventEnvelope["kind"],
  subjectId: string,
  payload: unknown
): Promise<EventEnvelope> => {
  const appended: Array<EventEnvelope> = []
  await Effect.runPromise(
    db.writeTogether(() => {
      appended.push(...appendWithAttention(db, kind, subjectId, payload))
    })
  )
  for (const event of appended) await Effect.runPromise(publisher.publish(event))
  return appended[0]!
}
