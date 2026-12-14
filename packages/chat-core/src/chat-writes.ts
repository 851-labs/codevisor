import type { EventEnvelope, SessionSummary } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { Effect } from "effect"

export interface ChatPublisher {
  readonly publish: (event: EventEnvelope) => Effect.Effect<void>
}

export interface EventWrites {
  readonly db: CodevisorDatabaseService
  readonly read: <A, E>(effect: Effect.Effect<A, E>) => A
  readonly append: (
    kind: EventEnvelope["kind"],
    subjectId: string,
    payload: unknown
  ) => EventEnvelope
}

export const writeEventsTogether = async <A>(
  db: CodevisorDatabaseService,
  fanout: ChatPublisher,
  write: (writes: EventWrites) => A,
  alsoWrite?: () => void
): Promise<A> => {
  const appended: Array<EventEnvelope> = []
  const writes: EventWrites = {
    db,
    read: Effect.runSync,
    append: (kind, subjectId, payload) => {
      const [event, ...followers] = appendWithAttention(db, kind, subjectId, payload)
      appended.push(event, ...followers)
      return event
    }
  }
  const result = await Effect.runPromise(
    db.writeTogether(() => {
      const written = write(writes)
      alsoWrite?.()
      return written
    })
  )
  for (const event of appended) await Effect.runPromise(fanout.publish(event))
  return result
}

export const appendAndPublish = (
  db: CodevisorDatabaseService,
  fanout: ChatPublisher,
  kind: EventEnvelope["kind"],
  subjectId: string,
  payload: unknown
): Promise<EventEnvelope> =>
  writeEventsTogether(db, fanout, (writes) => writes.append(kind, subjectId, payload))

const attentionKinds: ReadonlySet<EventEnvelope["kind"]> = new Set([
  "session.output",
  "session.updated",
  "session.error",
  "session.queue.updated",
  "session.authRequired",
  "bot.message"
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
    session.sidebarStateChangedAt
  ])
