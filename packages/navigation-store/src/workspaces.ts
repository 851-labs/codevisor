import {
  initialWorkspacePosition,
  workspacePositionEpoch,
  type UpdateWorkspaceRequest,
  type UpsertWorkspaceRequest
} from "@codevisor/api"
import { Effect } from "effect"

import { ensureCheckout, type CheckoutNaming } from "./checkouts.js"
import type { MainChatRules } from "./main-chat.js"
import { serializeLabels } from "./mappers.js"
import type { NavigationRows, StoredWorkspace } from "./navigation-rows.js"
import { NavigationNotFound } from "./panes.js"
import { changeWorkspace } from "./stored.js"

export interface WorkspaceContext extends CheckoutNaming {
  readonly rows: NavigationRows
  readonly mainChat: MainChatRules
  readonly serverId: string
  readonly clock: () => number
  readonly projectExists: (projectId: string) => Effect.Effect<boolean>
  readonly archiveFollowed: (
    workspaceId: string,
    change: { readonly from: string | null; readonly to: string | null },
    changedAt: string
  ) => Effect.Effect<void>
}

export type UpsertWorkspaceRecord = UpsertWorkspaceRequest & { readonly id?: string | undefined }

export const archivedStamp = (
  requested: boolean | undefined,
  currentlyArchived: boolean,
  currentStamp: string | undefined | null,
  now: string
): string | null => {
  const next = requested ?? currentlyArchived
  if (!next) return null
  return currentStamp ?? now
}

const headSidebarPosition = (rows: NavigationRows) =>
  Effect.map(rows.workspaces, (workspaces) =>
    workspaces.length === 0
      ? undefined
      : workspaces.map((workspace) => workspace.sidebar_position).toSorted()[0]
  )

const nextSidebarEpoch = (now: number, head: string | undefined, requested: string | undefined) =>
  Math.max(
    now,
    head === undefined ? 0 : workspacePositionEpoch(head) + 1,
    requested ? workspacePositionEpoch(requested) + 1 : 0
  )

const archiveFlipped = (wasArchived: boolean, stamp: string | null): boolean =>
  wasArchived !== (stamp !== null)

const assignDefaultCheckout = (
  context: WorkspaceContext,
  workspaceId: string,
  serverId: string,
  projectId: string,
  rootDirectory: string | undefined
) =>
  Effect.gen(function* () {
    if (rootDirectory === undefined) return
    const checkoutId = yield* ensureCheckout(context.rows, context, {
      serverId,
      projectId,
      path: rootDirectory
    })
    yield* changeWorkspace(context.rows, workspaceId, { default_checkout_id: checkoutId })
  })

export const upsertWorkspace = (context: WorkspaceContext, request: UpsertWorkspaceRecord) =>
  Effect.gen(function* () {
    const { rows } = context
    const projectId = context.canonicalId(request.projectId)
    if (!(yield* context.projectExists(projectId))) {
      throw new NavigationNotFound(`Project not found: ${projectId}`)
    }
    const now = context.now()
    const id = (request.id ?? context.newId()).toLowerCase()
    const existing = yield* rows.storedWorkspace(id)
    const epoch = nextSidebarEpoch(
      context.clock(),
      yield* headSidebarPosition(rows),
      request.sidebarOrderHead
    )
    const position =
      existing?.sidebar_position ?? request.sidebarPosition ?? initialWorkspacePosition(epoch, id)
    const stamp = archivedStamp(
      request.isArchived,
      existing?.is_archived === 1,
      existing?.archived_at ?? request.archivedAt,
      now
    )
    const labels = serializeLabels(request.labels)
    const next: StoredWorkspace = {
      id,
      server_id: existing?.server_id ?? context.serverId,
      project_id: projectId,
      name: request.name,
      has_custom_name: request.hasCustomName ? 1 : 0,
      is_archived: stamp === null ? 0 : 1,
      archived_at: stamp,
      created_at: existing?.created_at ?? request.createdAt ?? now,
      updated_at: existing === undefined ? null : now,
      sidebar_position: position,
      sidebar_order_revision: existing?.sidebar_order_revision ?? 1,
      labels: request.labels === undefined && existing !== undefined ? existing.labels : labels,
      main_session_id: existing?.main_session_id ?? null,
      default_checkout_id: existing?.default_checkout_id ?? null
    }
    yield* rows.putWorkspace(next)
    if (existing !== undefined) yield* context.mainChat.workspaceRenamed(id)
    yield* assignDefaultCheckout(context, id, context.serverId, projectId, request.rootDirectory)
    if (archiveFlipped(existing?.is_archived === 1, stamp)) {
      yield* context.archiveFollowed(id, { from: existing?.archived_at ?? null, to: stamp }, now)
    }
    return (yield* rows.workspace(id))!
  })

export const updateWorkspace = (
  context: WorkspaceContext,
  rawId: string,
  request: UpdateWorkspaceRequest
) =>
  Effect.gen(function* () {
    const { rows } = context
    const id = context.canonicalId(rawId)
    const existing = yield* rows.storedWorkspace(id)
    if (existing === undefined) throw new NavigationNotFound(`Workspace not found: ${id}`)
    const now = context.now()
    const stamp = archivedStamp(
      request.isArchived,
      existing.is_archived === 1,
      existing.archived_at ?? undefined,
      now
    )
    yield* rows.putWorkspace({
      ...existing,
      name: request.name ?? existing.name,
      has_custom_name: (request.hasCustomName ?? existing.has_custom_name === 1) ? 1 : 0,
      is_archived: stamp === null ? 0 : 1,
      archived_at: stamp,
      updated_at: now,
      sidebar_position: request.sidebarOrder?.position ?? existing.sidebar_position,
      sidebar_order_revision:
        existing.sidebar_order_revision + (request.sidebarOrder === undefined ? 0 : 1),
      labels: request.labels === undefined ? existing.labels : serializeLabels(request.labels)
    })
    yield* context.mainChat.workspaceRenamed(id)
    yield* assignDefaultCheckout(
      context,
      id,
      existing.server_id,
      existing.project_id,
      request.rootDirectory
    )
    if (archiveFlipped(existing.is_archived === 1, stamp)) {
      yield* context.archiveFollowed(id, { from: existing.archived_at, to: stamp }, now)
    }
    return (yield* rows.workspace(id))!
  })

export const deleteWorkspace = (context: WorkspaceContext, rawId: string) =>
  Effect.gen(function* () {
    const id = context.canonicalId(rawId)
    if (!(yield* context.rows.deleteWorkspace(id))) {
      throw new NavigationNotFound(`Workspace not found: ${rawId}`)
    }
  })
