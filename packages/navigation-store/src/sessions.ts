import { Effect } from "effect"

import type { MainChatRules } from "./main-chat.js"
import type { NavigationRows, SessionPlaceRow } from "./navigation-rows.js"
import {
  adoptDefaultCheckout,
  NavigationConflict,
  NavigationNotFound,
  nextPanePositionIn,
  sessionPaneOf,
  type PaneContext
} from "./panes.js"
import { storedPaneOf } from "./stored.js"

export interface SessionPlaceContext extends PaneContext {
  readonly mainChat: MainChatRules
}

const sessionsIn = (rows: NavigationRows, workspaceId: string) => rows.sessionsIn(workspaceId)

export const followWorkspaceArchive = (
  rows: NavigationRows,
  workspaceId: string,
  change: { readonly from: string | null; readonly to: string | null }
) =>
  Effect.gen(function* () {
    for (const session of yield* sessionsIn(rows, workspaceId)) {
      if (change.to === null) {
        if (session.is_archived === 1 && session.archived_at === change.from) {
          yield* rows.changeSession(session.id, { is_archived: 0, archived_at: null })
        }
      } else if (session.is_archived === 0) {
        yield* rows.changeSession(session.id, { is_archived: 1, archived_at: change.to })
      }
    }
  })

export const setSessionWorkspace = (
  context: SessionPlaceContext,
  rawSessionId: string,
  rawWorkspaceId: string | null | undefined
) =>
  Effect.gen(function* () {
    const { rows } = context
    const id = context.canonicalId(rawSessionId)
    const target = rawWorkspaceId == null ? null : context.canonicalId(rawWorkspaceId)
    const session = yield* rows.session(id)
    if (session === undefined) throw new NavigationNotFound(`Session not found: ${rawSessionId}`)
    if (session.workspace_id !== target) {
      yield* rows.changeSession(id, { workspace_id: target })
      yield* context.mainChat.sessionMoved(id, session.workspace_id, target)
    }
    if (target === null) {
      for (const pane of yield* rows.panes) {
        if (pane.resource_kind === "session" && pane.resource_id === id) {
          yield* rows.deletePane(pane.id)
        }
      }
      return
    }
    yield* adoptDefaultCheckout(context, target, id)
    const existing = yield* sessionPaneOf(rows, id)
    if (existing?.workspace_id === target) return
    if (existing !== undefined) {
      yield* rows.putPane({
        ...storedPaneOf(existing),
        workspace_id: target,
        position: yield* nextPanePositionIn(context, target, existing.id),
        revision: existing.revision + 1,
        updated_at: context.now()
      })
      return
    }
    const current = (yield* rows.session(id))!
    yield* rows.putPane({
      id,
      workspace_id: target,
      provider_id: "codevisor",
      pane_type: "chat",
      title: current.title || "Chat",
      resource_kind: "session",
      resource_id: id,
      resource_server_id: null,
      checkout_id: current.checkout_id,
      metadata: null,
      live_title: null,
      terminal_activity: null,
      revision: 1,
      position: yield* nextPanePositionIn(context, target, id),
      created_at: current.created_at,
      updated_at: null
    })
  })

export interface CreatedSessionPlace {
  readonly sessionId: string
  readonly paneId: string
}

export const placeSessionInNewWorkspace = (
  context: SessionPlaceContext,
  workspaceId: string,
  projectId: string,
  session: SessionPlaceRow,
  pane: { readonly id?: string | undefined; readonly title?: string | undefined } | undefined
) =>
  Effect.gen(function* () {
    const { rows } = context
    if (session.project_id.toLowerCase() !== projectId.toLowerCase()) {
      throw new NavigationConflict(
        `Session ${session.id} and workspace ${workspaceId} belong to different projects`
      )
    }
    const paneId = context.canonicalId(pane?.id ?? session.id)
    const title = pane?.title ?? (session.title || "Chat")
    if (session.workspace_id !== workspaceId) {
      yield* rows.changeSession(session.id, { workspace_id: workspaceId })
      yield* context.mainChat.sessionMoved(session.id, session.workspace_id, workspaceId)
    }
    yield* adoptDefaultCheckout(context, workspaceId, session.id)
    for (const other of yield* rows.panes) {
      if (
        other.id !== paneId &&
        other.resource_kind === "session" &&
        other.resource_id === session.id
      ) {
        yield* rows.deletePane(other.id)
      }
    }
    const checkoutId = (yield* rows.session(session.id))?.checkout_id ?? null
    const existing = yield* rows.pane(paneId)
    const position = yield* nextPanePositionIn(context, workspaceId, paneId)
    yield* rows.putPane({
      id: paneId,
      workspace_id: workspaceId,
      provider_id: "codevisor",
      pane_type: "chat",
      title,
      resource_kind: "session",
      resource_id: session.id,
      resource_server_id: existing?.resource_server_id ?? null,
      checkout_id: checkoutId,
      metadata: null,
      live_title: existing?.live_title ?? null,
      terminal_activity: existing?.terminal_activity ?? null,
      revision: existing === undefined ? 1 : existing.revision + 1,
      position:
        existing !== undefined && existing.workspace_id === workspaceId
          ? existing.position
          : position,
      created_at: existing?.created_at ?? session.created_at,
      updated_at: existing === undefined ? null : context.now()
    })
    return { sessionId: session.id, paneId }
  })

export const deleteSessionPanes = (rows: NavigationRows, sessionId: string) =>
  Effect.gen(function* () {
    for (const pane of yield* rows.panes) {
      if (pane.resource_kind === "session" && pane.resource_id === sessionId) {
        yield* rows.deletePane(pane.id)
      }
    }
  })

export const harnessTitle = (context: SessionPlaceContext, sessionId: string, title: string) =>
  Effect.gen(function* () {
    const session = yield* context.rows.session(sessionId)
    if (session === undefined || session.title_is_user_set !== 0 || session.title === title) {
      return false
    }
    yield* context.rows.changeSession(sessionId, { title })
    yield* context.mainChat.sessionRetitled(sessionId)
    return true
  })
