import {
  nextPanePosition,
  type UpdateWorkspacePaneRequest,
  type UpsertWorkspacePaneRequest
} from "@codevisor/api"
import { Effect } from "effect"

import { paneCheckoutId } from "./checkouts.js"
import type { MainChatRules } from "./main-chat.js"
import type {
  NavigationRows,
  SessionPlaceRow,
  StoredPane,
  WorkspacePaneRow
} from "./navigation-rows.js"
import { compareBy } from "./order.js"
import { changeWorkspace, storedPaneOf } from "./stored.js"

export interface PaneContext {
  readonly rows: NavigationRows
  readonly mainChat: MainChatRules
  readonly canonicalId: (id: string) => string
  readonly newId: () => string
  readonly now: () => string
  readonly clock: () => number
}

export class NavigationNotFound extends Error {
  override readonly name = "NavigationNotFound"
}

export class NavigationConflict extends Error {
  override readonly name = "NavigationConflict"
}

const byPosition = compareBy<WorkspacePaneRow>(
  (pane) => pane.position,
  (pane) => pane.created_at,
  (pane) => pane.id
)

export const orderedPanes = (panes: ReadonlyArray<WorkspacePaneRow>) => panes.toSorted(byPosition)

export const panesIn = (rows: NavigationRows, workspaceId: string) =>
  Effect.map(rows.panes, (panes) =>
    orderedPanes(panes.filter((pane) => pane.workspace_id === workspaceId))
  )

export const nextPanePositionIn = (context: PaneContext, workspaceId: string, paneId: string) =>
  Effect.gen(function* () {
    const positions = (yield* panesIn(context.rows, workspaceId))
      .filter((pane) => pane.position !== "" && pane.id !== paneId)
      .map((pane) => pane.position)
    const last = positions.length === 0 ? undefined : positions.toSorted().at(-1)
    return nextPanePosition(last, context.clock(), paneId)
  })

const sameResource = (pane: WorkspacePaneRow, kind: string | null, resourceId: string | null) =>
  pane.resource_kind === kind &&
  (pane.resource_id?.toLowerCase() ?? null) === (resourceId?.toLowerCase() ?? null)

export const discardConflictingPanes = (
  context: PaneContext,
  paneId: string,
  resourceKind: string,
  resourceId: string,
  workspaceId: string
) =>
  Effect.gen(function* () {
    const conflicting = (yield* context.rows.panes).filter(
      (pane) =>
        pane.id !== paneId && pane.resource_kind === resourceKind && pane.resource_id === resourceId
    )
    const sameWorkspace = conflicting.filter((pane) => pane.workspace_id === workspaceId)
    const positions = sameWorkspace
      .map((pane) => pane.position)
      .filter((position) => position !== "")
    const replaced = positions.length === 0 ? undefined : positions.toSorted()[0]
    for (const pane of conflicting) {
      if (pane.workspace_id === workspaceId || resourceKind === "session") {
        yield* context.rows.deletePane(pane.id)
      }
    }
    return replaced
  })

export const adoptDefaultCheckout = (
  context: PaneContext,
  workspaceId: string,
  sessionId: string
) =>
  Effect.gen(function* () {
    const workspace = yield* context.rows.storedWorkspace(workspaceId)
    if (workspace === undefined || workspace.default_checkout_id !== null) return
    let main: SessionPlaceRow | undefined
    if (workspace.main_session_id !== null) {
      main = yield* context.rows.session(workspace.main_session_id)
    }
    const session = yield* context.rows.session(sessionId)
    yield* changeWorkspace(context.rows, workspaceId, {
      default_checkout_id: main?.checkout_id ?? session?.checkout_id ?? null
    })
  })

export const assignPaneSession = (
  context: PaneContext,
  workspaceId: string,
  resourceKind: string | null | undefined,
  resourceId: string | null
) =>
  Effect.gen(function* () {
    if (resourceKind !== "session" || resourceId === null) return
    const session = yield* context.rows.session(resourceId)
    const workspace = yield* context.rows.storedWorkspace(workspaceId)
    if (session === undefined || workspace?.project_id !== session.project_id) return
    if (session.workspace_id !== workspaceId) {
      yield* context.rows.changeSession(resourceId, { workspace_id: workspaceId })
      yield* context.mainChat.sessionMoved(resourceId, session.workspace_id, workspaceId)
    }
    yield* adoptDefaultCheckout(context, workspaceId, resourceId)
  })

const requestedResourceId = (
  context: PaneContext,
  existing: WorkspacePaneRow | undefined,
  workspaceId: string,
  request: UpsertWorkspacePaneRequest
): string | null => {
  if (existing !== undefined && existing.workspace_id !== workspaceId) {
    throw new NavigationConflict(
      `Pane ${existing.id} belongs to workspace ${existing.workspace_id}`
    )
  }
  if ((request.resourceKind === undefined) !== (request.resourceId === undefined)) {
    throw new NavigationConflict("resourceKind and resourceId must be provided together")
  }
  return request.resourceId === undefined ? null : context.canonicalId(request.resourceId)
}

const paneContentChanged = (existing: WorkspacePaneRow, next: StoredPane): boolean =>
  existing.provider_id !== next.provider_id ||
  existing.pane_type !== next.pane_type ||
  existing.title !== next.title ||
  existing.resource_kind !== next.resource_kind ||
  existing.resource_id !== next.resource_id ||
  (existing.resource_server_id ?? null) !== next.resource_server_id ||
  (existing.checkout_id ?? null) !== next.checkout_id ||
  existing.metadata !== next.metadata

export const upsertWorkspacePane = (
  context: PaneContext,
  rawWorkspaceId: string,
  request: UpsertWorkspacePaneRequest
) =>
  Effect.gen(function* () {
    const { rows } = context
    const workspaceId = context.canonicalId(rawWorkspaceId)
    const id = context.canonicalId(request.id ?? context.newId())
    const now = context.now()
    const existing = yield* rows.pane(id)
    const resourceId = requestedResourceId(context, existing, workspaceId, request)
    const resourceKind = request.resourceKind ?? null
    let replacedPosition: string | undefined
    if (resourceKind !== null && resourceId !== null) {
      replacedPosition = yield* discardConflictingPanes(
        context,
        id,
        resourceKind,
        resourceId,
        workspaceId
      )
    }
    const checkoutId = yield* paneCheckoutId(
      rows,
      context.canonicalId,
      workspaceId,
      resourceKind,
      resourceId,
      request.checkoutId
    )
    const content = {
      provider_id: request.providerId,
      pane_type: request.paneType,
      title: request.title,
      resource_kind: resourceKind,
      resource_id: resourceId,
      resource_server_id: request.resourceServerId ?? null,
      checkout_id: checkoutId,
      metadata: request.metadata ?? null
    }
    if (existing === undefined) {
      yield* rows.putPane({
        id,
        workspace_id: workspaceId,
        ...content,
        live_title: null,
        terminal_activity: null,
        revision: 1,
        position: replacedPosition ?? (yield* nextPanePositionIn(context, workspaceId, id)),
        created_at: request.createdAt ?? now,
        updated_at: null
      })
    } else {
      const next: StoredPane = { ...storedPaneOf(existing), ...content }
      if (paneContentChanged(existing, next)) {
        const keep = sameResource(existing, resourceKind, resourceId)
        yield* rows.putPane({
          ...next,
          live_title: keep ? existing.live_title : null,
          terminal_activity: keep ? existing.terminal_activity : null,
          revision: existing.revision + 1,
          updated_at: now
        })
      }
    }
    yield* assignPaneSession(context, workspaceId, resourceKind, resourceId)
    return (yield* rows.pane(id))!
  })

const scopedPane = (context: PaneContext, workspaceId: string, paneId: string) =>
  Effect.gen(function* () {
    const existing = yield* context.rows.pane(paneId)
    if (existing === undefined || existing.workspace_id !== workspaceId) {
      throw new NavigationNotFound(`Workspace pane not found: ${paneId}`)
    }
    return existing
  })

const contentRequested = (request: UpdateWorkspacePaneRequest): boolean =>
  request.position === undefined ||
  Object.entries(request).some(([key, value]) => key !== "position" && value !== undefined)

export const updateWorkspacePane = (
  context: PaneContext,
  rawWorkspaceId: string,
  rawPaneId: string,
  request: UpdateWorkspacePaneRequest
) =>
  Effect.gen(function* () {
    const workspaceId = context.canonicalId(rawWorkspaceId)
    const paneId = context.canonicalId(rawPaneId)
    const existing = yield* scopedPane(context, workspaceId, paneId)
    const resourceKind =
      request.resourceKind === undefined ? existing.resource_kind : request.resourceKind
    let resourceId = existing.resource_id
    if (request.resourceId === null) resourceId = null
    else if (request.resourceId !== undefined) resourceId = context.canonicalId(request.resourceId)
    if ((resourceKind === null) !== (resourceId === null)) {
      throw new NavigationConflict("resourceKind and resourceId must be provided together")
    }
    const keep = sameResource(existing, resourceKind, resourceId)
    if (resourceKind !== null && resourceId !== null) {
      yield* discardConflictingPanes(context, paneId, resourceKind, resourceId, workspaceId)
    }
    const checkoutId = yield* paneCheckoutId(
      context.rows,
      context.canonicalId,
      workspaceId,
      resourceKind,
      resourceId,
      existing.checkout_id
    )
    yield* context.rows.putPane({
      ...storedPaneOf(existing),
      provider_id: request.providerId ?? existing.provider_id,
      pane_type: request.paneType ?? existing.pane_type,
      title: request.title ?? existing.title,
      resource_kind: resourceKind,
      resource_id: resourceId,
      checkout_id: checkoutId,
      metadata: request.metadata === undefined ? existing.metadata : request.metadata,
      position: request.position ?? existing.position,
      revision: existing.revision + (contentRequested(request) ? 1 : 0),
      updated_at: context.now(),
      live_title: keep ? existing.live_title : null,
      terminal_activity: keep ? existing.terminal_activity : null
    })
    yield* assignPaneSession(context, workspaceId, resourceKind, resourceId)
    return (yield* context.rows.pane(paneId))!
  })

export const deleteWorkspacePane = (
  context: PaneContext,
  rawWorkspaceId: string,
  rawPaneId: string
) =>
  Effect.gen(function* () {
    const workspaceId = context.canonicalId(rawWorkspaceId)
    const paneId = context.canonicalId(rawPaneId)
    if ((yield* context.rows.storedWorkspace(workspaceId)) === undefined) {
      throw new NavigationNotFound(`Workspace not found: ${workspaceId}`)
    }
    const pane = yield* context.rows.pane(paneId)
    if (pane?.workspace_id === workspaceId) yield* context.rows.deletePane(paneId)
  })

export const promoteWorkspacePaneToSession = (
  context: PaneContext,
  rawWorkspaceId: string,
  rawPaneId: string,
  rawSessionId: string,
  title: string
) =>
  Effect.gen(function* () {
    const workspaceId = context.canonicalId(rawWorkspaceId)
    const paneId = context.canonicalId(rawPaneId)
    const sessionId = context.canonicalId(rawSessionId)
    const pane = yield* context.rows.pane(paneId)
    if (pane?.workspace_id !== workspaceId) {
      throw new NavigationNotFound(`Workspace pane not found: ${paneId}`)
    }
    const workspace = yield* context.rows.storedWorkspace(workspaceId)
    const session = yield* context.rows.session(sessionId)
    if (session === undefined) throw new NavigationNotFound(`Session not found: ${sessionId}`)
    if (workspace === undefined) throw new NavigationNotFound(`Workspace not found: ${workspaceId}`)
    if (session.project_id !== workspace.project_id) {
      throw new NavigationConflict(
        `Session ${sessionId} and workspace ${workspaceId} belong to different projects`
      )
    }
    yield* discardConflictingPanes(context, paneId, "session", sessionId, workspaceId)
    const current = (yield* context.rows.pane(paneId))!
    yield* context.rows.putPane({
      ...storedPaneOf(current),
      provider_id: "codevisor",
      pane_type: "chat",
      title,
      resource_kind: "session",
      resource_id: sessionId,
      checkout_id: session.checkout_id,
      metadata: null,
      live_title: null,
      terminal_activity: null,
      revision: current.revision + 1,
      updated_at: context.now()
    })
    yield* assignPaneSession(context, workspaceId, "session", sessionId)
    return (yield* context.rows.pane(paneId))!
  })

export const reorderWorkspacePanes = (
  context: PaneContext,
  rawWorkspaceId: string,
  paneIds: ReadonlyArray<string>
) =>
  Effect.gen(function* () {
    const workspaceId = context.canonicalId(rawWorkspaceId)
    const current = yield* panesIn(context.rows, workspaceId)
    const known = new Set(current.map((pane) => pane.id))
    const listed = paneIds
      .map((id) => context.canonicalId(id))
      .filter((id, index, all) => known.has(id) && all.indexOf(id) === index)
    const unlisted = current.filter((pane) => !listed.includes(pane.id)).map((pane) => pane.id)
    const now = context.now()
    let previous: string | undefined
    for (const id of [...listed, ...unlisted]) {
      const position = nextPanePosition(previous, context.clock(), id)
      const pane = current.find((candidate) => candidate.id === id)!
      if (pane.position !== position) {
        yield* context.rows.putPane({ ...storedPaneOf(pane), position, updated_at: now })
      }
      previous = position
    }
    return yield* panesIn(context.rows, workspaceId)
  })

export const sessionPaneOf = (rows: NavigationRows, sessionId: string) =>
  Effect.map(rows.panes, (panes) =>
    panes.find((pane) => pane.resource_kind === "session" && pane.resource_id === sessionId)
  )

export const storedWorkspaceExists = (rows: NavigationRows, workspaceId: string) =>
  Effect.map(rows.storedWorkspace(workspaceId), (workspace) => workspace !== undefined)
