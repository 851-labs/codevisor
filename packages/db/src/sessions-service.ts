import { randomUUID } from "node:crypto"

import type { CreateSessionRequest, SessionSummary, UpdateSessionRequest } from "@codevisor/api"
import { isoTimestamp } from "@codevisor/api"
import { pendingQuestionFromRaw } from "@codevisor/chat-store"
import { Effect } from "effect"

import { agentReferenceValues } from "./agent-references.js"
import { ensureCheckout, sessionCheckoutPlace } from "./checkouts.js"
import { pendingQuestionRows } from "./common-rows.js"
import { attempt } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { serializeLabels, sessionFromRow } from "./row-mappers.js"
import { sessionRows } from "./rows.js"
import type { ServiceContext } from "./service-context.js"
import type { CodevisorDatabaseService } from "./service.js"
import { makeSessionAttentionService } from "./session-attention-service.js"
import { navigationFor, runNavigation } from "./workspaces-service.js"

export const insertSessionRow = (
  context: ServiceContext,
  request: CreateSessionRequest
): SessionSummary => {
  const { sqlite, config, getSession } = context

  const now = isoTimestamp()
  const id = (request.id ?? randomUUID()).toLowerCase()
  const projectId = canonicalUuid(request.projectId)
  sqlite
    .prepare(sessionSql.insert)
    .run(
      id,
      projectId,
      config.serverId,
      request.harnessId,
      request.harnessAccountId ?? null,
      request.agentSessionId ?? null,
      request.title ?? "New Session",
      request.origin ?? "codevisor",
      request.workspaceId == null ? null : canonicalUuid(request.workspaceId),
      checkoutIdFor(context, projectId, request.worktreeName),
      request.createdAt ?? now,
      request.updatedAt ?? null,
      request.updatedAt ?? request.createdAt ?? now,
      request.createdBy ?? null,
      ...agentReferenceValues(request, config.serverId),
      serializeLabels(request.labels),
      JSON.stringify(request.configSelections ?? {})
    )
  const nav = navigationFor(context)
  const place = runNavigation(nav.rows.session(id))
  if (place !== undefined) runNavigation(nav.sessionAdded(place))
  return getSession(id)
}

export const makeSessionsService = (
  context: ServiceContext
): Pick<
  CodevisorDatabaseService,
  | "createSession"
  | "listSessions"
  | "getSessionSummary"
  | "getSessionPendingQuestion"
  | "markSessionRead"
  | "markSessionUnread"
  | "clearSessionPlanApproval"
  | "settleSessionAttention"
  | "listPendingAttentionSettles"
  | "getAttentionSettleDeadline"
  | "retireSessionTurn"
  | "archiveSession"
  | "detachSession"
  | "getFinishedTurn"
  | "listFinishedTurns"
  | "markTurnAnnounced"
  | "updateSession"
  | "replaceSessionConfigSelections"
  | "updateSessionTitleFromHarness"
  | "deleteSession"
> => {
  const { sqlite, getSession } = context

  const createSession = Effect.fn("CodevisorDatabase.createSession")(function* (
    request: CreateSessionRequest
  ) {
    return yield* attempt("createSession", () => insertSessionRow(context, request))
  })

  return {
    createSession,
    listSessions: attempt("listSessions", () => sessionsByRecency(context)),
    getSessionSummary: (id) => attempt("getSessionSummary", () => getSession(id)),
    getSessionPendingQuestion: (rawId) =>
      attempt("getSessionPendingQuestion", () =>
        pendingQuestionFromRaw(pendingQuestionJson(sqlite, rawId))
      ),
    ...makeSessionAttentionService(sqlite, getSession),
    updateSession: (rawId, request) =>
      attempt("updateSession", () => {
        const id = canonicalUuid(rawId)
        const current = getSession(id)
        const nav = navigationFor(context)
        sqlite.transaction(() => {
          const before = runNavigation(nav.rows.session(id))
          sqlite
            .prepare(sessionSql.update)
            .run(...sessionUpdateParams(context, id, request, current))
          const after = runNavigation(nav.rows.session(id))
          if (
            before?.title !== after?.title ||
            before?.title_is_user_set !== after?.title_is_user_set
          ) {
            runNavigation(nav.mainChat.sessionRetitled(id))
          }
        })()
        return getSession(id)
      }),
    replaceSessionConfigSelections: (rawId, selections, unavailable) =>
      attempt("replaceSessionConfigSelections", () => {
        const id = canonicalUuid(rawId)
        getSession(id)
        if (unavailable === undefined) {
          sqlite.prepare(configSelectionSql.replace).run(JSON.stringify(selections), id)
          return
        }
        sqlite
          .prepare(configSelectionSql.replaceWithUnavailable)
          .run(JSON.stringify(selections), JSON.stringify(unavailable), id)
      }),
    updateSessionTitleFromHarness: (rawId, title) =>
      attempt("updateSessionTitleFromHarness", () => {
        const id = canonicalUuid(rawId)
        const nav = navigationFor(context)
        const changed = sqlite.transaction(() => runNavigation(nav.harnessTitle(id, title)))()
        if (!changed) {
          getSession(id)
          return undefined
        }
        return getSession(id)
      }),
    deleteSession: (rawId) =>
      attempt("deleteSession", () => {
        const id = canonicalUuid(rawId)
        const nav = navigationFor(context)
        sqlite.transaction(() => {
          const place = runNavigation(nav.rows.session(id))
          runNavigation(nav.deleteSessionPanes(id))
          sqlite.prepare(sessionSql.delete).run(id)
          runNavigation(nav.sessionDeleted(id, place?.workspace_id ?? null))
        })()
      })
  }
}

const sessionsByRecency = (context: ServiceContext): ReadonlyArray<SessionSummary> => {
  const { sqlite, localLocationFor, sessionSummarySelect } = context

  return sqlite
    .prepare(sessionListSql(sessionSummarySelect))
    .all()
    .map((raw) => {
      const row = sessionRows.one(raw)
      return sessionFromRow(row, localLocationFor(row.project_id)?.folder_path)
    })
}

const checkoutIdFor = (
  context: ServiceContext,
  projectId: string,
  worktreeName: string | undefined
): string | null => {
  const { sqlite, config, localLocationFor } = context
  const place = sessionCheckoutPlace(
    config.serverId,
    projectId,
    localLocationFor(projectId)?.folder_path,
    worktreeName
  )
  if (place === undefined) return null
  return ensureCheckout(sqlite, place)
}

const updatedCheckoutId = (
  context: ServiceContext,
  current: SessionSummary,
  projectId: string,
  worktreeName: string | undefined
): string | null => {
  const stays = projectId === current.projectId && worktreeName === current.worktreeName
  if (stays && worktreeName !== undefined && current.checkoutId !== undefined)
    return current.checkoutId
  return checkoutIdFor(context, projectId, worktreeName)
}

const updatedWorktreeName = (
  request: UpdateSessionRequest,
  current: SessionSummary
): string | undefined => {
  if (request.projectId === undefined) return request.worktreeName ?? current.worktreeName
  return request.worktreeName
}

const sessionUpdateParams = (
  context: ServiceContext,
  id: string,
  request: UpdateSessionRequest,
  current: SessionSummary
): ReadonlyArray<string | number | null> => {
  const projectId =
    request.projectId === undefined ? current.projectId : canonicalUuid(request.projectId)
  const worktreeName = updatedWorktreeName(request, current)
  return [
    request.titleIntent ?? null,
    request.title ?? current.title,
    request.title ?? current.title,
    request.titleIntent ?? null,
    request.titleIntent ?? null,
    request.title ?? null,
    request.title ?? null,
    request.title ?? null,
    request.agentSessionId ?? current.agentSessionId ?? null,
    projectId,
    updatedCheckoutId(context, current, projectId, worktreeName),
    request.harnessId ?? current.harnessId,
    accountAfterUpdate(request, current),
    request.updatedAt ?? current.updatedAt ?? null,
    request.labels === undefined ? 0 : 1,
    serializeLabels(request.labels),
    id
  ]
}

const accountAfterUpdate = (
  request: UpdateSessionRequest,
  current: SessionSummary
): string | null => {
  if (changesHarness(request, current)) return null
  return current.harnessAccountId ?? null
}

const changesHarness = (request: UpdateSessionRequest, current: SessionSummary): boolean =>
  request.harnessId !== undefined && request.harnessId !== current.harnessId

const pendingQuestionJson = (sqlite: ServiceContext["sqlite"], rawId: string): string | null =>
  pendingQuestionRows.maybe(sqlite.prepare(sessionSql.pendingQuestion).get(canonicalUuid(rawId)))
    ?.pending_question ?? null

export const sessionListSql = (summarySelect: string): string =>
  `${summarySelect} order by coalesce(sessions.updated_at, sessions.created_at) desc`

const sessionSql = {
  insert: `insert into sessions (
            id, project_id, server_id, harness_id, harness_account_id, agent_session_id,
            title, origin, workspace_id, checkout_id, created_at, updated_at,
            sidebar_state, sidebar_state_changed_at, created_by, created_by_agent_id,
            created_by_agent_machine_id, forked_from_agent_id, forked_from_agent_machine_id,
            labels, config_selections
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?)`,
  pendingQuestion: "select pending_question from sessions where id = ?",
  update: `update sessions set
              title = case
                when ? = 'fallback' then case
                  when title_is_user_set = 0 and title in ('New Chat', 'New Session') then ?
                  else title
                end
                else ?
              end,
              title_is_user_set = case
                when ? = 'fallback' then title_is_user_set
                when ? = 'rename' and ? is not null then 1
                when ? is not null and ? <> title then 1
                else title_is_user_set
              end,
              agent_session_id = ?, project_id = ?, checkout_id = ?,
              harness_id = ?, harness_account_id = ?, updated_at = ?,
              labels = case when ? then ? else labels end
             where id = ?`,
  delete: "delete from sessions where id = ?"
}

const configSelectionSql = {
  replace: "update sessions set config_selections = ? where id = ?",
  replaceWithUnavailable:
    "update sessions set config_selections = ?, unavailable_config_selections = ? where id = ?"
}
