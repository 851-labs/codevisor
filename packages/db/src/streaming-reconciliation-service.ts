import type { EventEnvelope } from "@codevisor/api"
import { isAgentQuestion, setupQuestionPresentation } from "@codevisor/chat-store"
import { Effect } from "effect"

import { attempt, type DatabaseError } from "./errors.js"
import { makeEventsService } from "./events-service.js"
import { canonicalUuid } from "./ids.js"
import type { ServiceContext } from "./service-context.js"
import type { CodevisorDatabaseService } from "./service.js"
import { makeTranscriptService } from "./transcript-service.js"

export type ReconcileQuietStreamingSession = (
  sessionId: string,
  quietSinceIso: string
) => Effect.Effect<
  { readonly repaired: number; readonly events: ReadonlyArray<EventEnvelope> },
  DatabaseError
>

export const makeStreamingReconciliationService = (
  context: ServiceContext
): Pick<CodevisorDatabaseService, "reconcileQuietStreamingSession"> => {
  const transcript = makeTranscriptService(context)
  const journal = makeEventsService(context)
  return {
    reconcileQuietStreamingSession: (rawId, quietSinceIso) =>
      attempt("reconcileQuietStreamingSession", () =>
        context.sqlite.transaction(() => {
          const id = canonicalUuid(rawId)
          if (!quietSince(context.sqlite, id, quietSinceIso)) return { repaired: 0, events: [] }
          const page = Effect.runSync(transcript.getTranscriptPage(id, undefined, 1))
          const active = page.items.at(-1)
          const pending = page.pendingQuestion
          const agentQuestion = pending !== undefined && isAgentQuestion(pending)
          const setupPrompt =
            pending !== undefined && setupQuestionPresentation(pending) !== undefined
          const orphaned =
            active?.role === "assistant" &&
            (active.isGenerating ||
              ((agentQuestion || setupPrompt) && active.stopReason === undefined))
          const events: EventEnvelope[] = []
          const append = (kind: EventEnvelope["kind"], payload: unknown): void => {
            events.push(Effect.runSync(journal.appendEvent(kind, id, payload)))
          }
          let repaired = Effect.runSync(
            transcript.closeStaleAssistantChatItems(id, orphaned ? active.id : undefined)
          )
          if (orphaned) {
            if (setupPrompt) {
              append("session.output", {
                outcome: "cancelled",
                ...pending,
                sessionUpdate: "question_resolved",
                serverId: context.config.serverId
              })
            }
            append("session.updated", {
              ...(active.turnId === undefined
                ? {}
                : { initiatedBy: "user", turnId: active.turnId, turnState: "ended" }),
              serverId: context.config.serverId,
              stopReason: "end_turn",
              ...(agentQuestion ? { stopKind: "interrupted" } : {})
            })
            repaired += 1
          }
          if (repaired > 0) append("session.attention.updated", context.getSession(id))
          return { repaired, events }
        })()
      )
  }
}

const quietSince = (sqlite: ServiceContext["sqlite"], id: string, quietSinceIso: string): boolean =>
  sqlite.prepare(quietSessionSql).get(id, quietSinceIso) !== undefined

const quietSessionSql =
  "select 1 from sessions where id = ? and coalesce(last_event_at, created_at) <= ?"
