import { randomUUID } from "node:crypto"

import {
  initialWorkspacePosition,
  workspacePositionEpoch,
  isoTimestamp,
  type UpdateWorkspaceRequest,
  type Workspace
} from "@codevisor/api"
import type Database from "better-sqlite3"

import { ensureCheckout, listCheckoutRows } from "./checkouts.js"
import { attempt } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { reorderPanePositions } from "./pane-position.js"
import { worktreeNameAt } from "./paths.js"
import {
  checkoutFromRow,
  serializeLabels,
  workspaceFromRow,
  workspacePaneFromRow
} from "./row-mappers.js"
import { rowReader, text } from "./row-reader.js"
import { workspacePaneRows, workspaceRows, type WorkspaceRow } from "./rows.js"
import { archivedStamp, type ServiceContext } from "./service-context.js"
import type { CodevisorDatabaseService } from "./service.js"
import { followWorkspaceArchive } from "./session-archive.js"
import { makeSessionWorkspacesService } from "./session-workspaces-service.js"
import { projectHandleAllocator, projectHandles } from "./workspace-handles.js"
import * as panes from "./workspace-pane-operations.js"
import type { UpsertWorkspaceRecord } from "./workspace-service-types.js"

export const readWorkspaceRow = (sqlite: ServiceContext["sqlite"], id: string) =>
  workspaceRows.maybe(sqlite.prepare(workspaceSql.byId).get(id))

export const listWorkspaceRows = (sqlite: ServiceContext["sqlite"]) =>
  workspaceRows.all(sqlite.prepare(workspaceSql.list).all()).map(workspaceFromRow)

export const upsertWorkspaceRow = (
  context: ServiceContext,
  request: UpsertWorkspaceRecord,
  worktreeName?: string
): Workspace => {
  const { sqlite, config, getProject } = context

  const projectId = canonicalUuid(request.projectId)
  getProject(projectId)
  const now = isoTimestamp()
  const id = (request.id ?? randomUUID()).toLowerCase()
  const existing = readWorkspaceRow(sqlite, id)
  const epoch = nextSidebarEpoch(headSidebarPosition(sqlite), request.sidebarOrderHead)
  const position =
    existing?.sidebar_position ?? request.sidebarPosition ?? initialWorkspacePosition(epoch, id)
  const stamp = archivedStamp(
    request.isArchived,
    existing?.is_archived === 1,
    existing?.archived_at ?? request.archivedAt
  )
  sqlite.transaction(() => {
    const handle =
      existing?.project_id === projectId && existing.handle
        ? existing.handle
        : projectHandleAllocator(sqlite, projectId)(
            id,
            existing?.handle ||
              worktreeName ||
              (request.rootDirectory && worktreeNameAt(projectId, request.rootDirectory))
          )
    writeWorkspace(
      sqlite,
      { id, serverId: config.serverId, projectId, handle, position, stamp, now },
      request
    )
    assignDefaultCheckout(sqlite, id, config.serverId, projectId, request.rootDirectory)
    if (archiveFlipped(existing, stamp)) {
      followWorkspaceArchive(sqlite, id, { from: existing?.archived_at ?? null, to: stamp }, now)
    }
  })()
  return readWorkspace(sqlite, id)
}

export const makeWorkspacesService = (
  context: ServiceContext
): Pick<
  CodevisorDatabaseService,
  | "listWorkspaceHandles"
  | "listWorkspaces"
  | "upsertWorkspace"
  | "updateWorkspace"
  | "deleteWorkspace"
  | "getWorkspaceSnapshot"
  | "listWorkspacePanes"
  | "upsertWorkspacePane"
  | "updateWorkspacePane"
  | "reorderWorkspacePanes"
  | "deleteWorkspacePane"
  | "promoteWorkspacePaneToSession"
  | "setSessionWorkspace"
> => {
  const { sqlite } = context

  return {
    ...makeSessionWorkspacesService(context),
    listWorkspaceHandles: (projectId) =>
      attempt("listWorkspaceHandles", () => projectHandles(sqlite, canonicalUuid(projectId))),
    listWorkspaces: attempt("listWorkspaces", () => listWorkspaceRows(sqlite)),
    upsertWorkspace: (request) =>
      attempt("upsertWorkspace", () => upsertWorkspaceRow(context, request)),
    updateWorkspace: (rawId, request) =>
      attempt("updateWorkspace", () => {
        const id = canonicalUuid(rawId)
        const existing = readWorkspaceRow(sqlite, id)
        if (existing === undefined) {
          throw new Error(`Workspace not found: ${id}`)
        }
        const stamp = archivedStamp(
          request.isArchived,
          existing.is_archived === 1,
          existing.archived_at ?? undefined
        )
        sqlite.transaction(() => {
          sqlite
            .prepare(workspaceSql.update)
            .run(...workspaceUpdateParams(id, existing, request, stamp))
          assignDefaultCheckout(
            sqlite,
            id,
            existing.server_id,
            existing.project_id,
            request.rootDirectory
          )
          if (archiveFlipped(existing, stamp)) {
            followWorkspaceArchive(
              sqlite,
              id,
              { from: existing.archived_at, to: stamp },
              isoTimestamp()
            )
          }
        })()
        return readWorkspace(sqlite, id)
      }),
    deleteWorkspace: (id) =>
      attempt("deleteWorkspace", () => {
        const result = sqlite.prepare(workspaceSql.delete).run(canonicalUuid(id))
        if (result.changes === 0) {
          throw new Error(`Workspace not found: ${id}`)
        }
      }),
    getWorkspaceSnapshot: attempt("getWorkspaceSnapshot", () =>
      sqlite.transaction(() => ({
        workspaces: listWorkspaceRows(sqlite),
        panes: panes.listWorkspacePanes(sqlite),
        checkouts: listCheckoutRows(sqlite).map(checkoutFromRow)
      }))()
    ),
    listWorkspacePanes: attempt("listWorkspacePanes", () => panes.listWorkspacePanes(sqlite)),
    upsertWorkspacePane: (workspaceId, request) =>
      attempt("upsertWorkspacePane", () => panes.upsertWorkspacePane(sqlite, workspaceId, request)),
    updateWorkspacePane: (workspaceId, paneId, request) =>
      attempt("updateWorkspacePane", () =>
        panes.updateWorkspacePane(sqlite, workspaceId, paneId, request)
      ),
    reorderWorkspacePanes: (rawWorkspaceId, paneIds) =>
      attempt("reorderWorkspacePanes", () => {
        const workspaceId = canonicalUuid(rawWorkspaceId)
        const select = sqlite.prepare(orderedPanesSql)
        return sqlite.transaction(() => {
          const currentPanes = panesFrom(select, workspaceId)
          reorderPanePositions(sqlite, currentPanes, paneIds)
          return panesFrom(select, workspaceId).map(workspacePaneFromRow)
        })()
      }),
    deleteWorkspacePane: (workspaceId, paneId) =>
      attempt("deleteWorkspacePane", () => panes.deleteWorkspacePane(sqlite, workspaceId, paneId)),
    promoteWorkspacePaneToSession: (workspaceId, paneId, sessionId, title) =>
      attempt("promoteWorkspacePaneToSession", () =>
        panes.promoteWorkspacePaneToSession(sqlite, workspaceId, paneId, sessionId, title)
      )
  }
}

interface WorkspaceWrite {
  readonly id: string
  readonly serverId: string
  readonly projectId: string
  readonly handle: string
  readonly position: string
  readonly stamp: string | null
  readonly now: string
}

export const readWorkspace = (sqlite: ServiceContext["sqlite"], id: string): Workspace =>
  workspaceFromRow(workspaceRows.one(sqlite.prepare(workspaceSql.byId).get(id)))

const assignDefaultCheckout = (
  sqlite: ServiceContext["sqlite"],
  workspaceId: string,
  serverId: string,
  projectId: string,
  rootDirectory: string | undefined
): void => {
  if (rootDirectory === undefined) return
  const checkoutId = ensureCheckout(sqlite, { serverId, projectId, path: rootDirectory })
  sqlite.prepare(workspaceSql.setDefaultCheckout).run(checkoutId, workspaceId)
}

const archiveFlipped = (existing: WorkspaceRow | undefined, stamp: string | null): boolean =>
  (existing?.is_archived === 1) !== (stamp !== null)

const headSidebarPosition = (sqlite: ServiceContext["sqlite"]): string | undefined =>
  sidebarPositionRows.maybe(sqlite.prepare(workspaceSql.headPosition).get())?.sidebar_position

const nextSidebarEpoch = (head: string | undefined, requestedHead: string | undefined): number =>
  Math.max(
    Date.now(),
    head === undefined ? 0 : workspacePositionEpoch(head) + 1,
    requestedHead ? workspacePositionEpoch(requestedHead) + 1 : 0
  )

const writeWorkspace = (
  sqlite: ServiceContext["sqlite"],
  write: WorkspaceWrite,
  request: UpsertWorkspaceRecord
): void => {
  sqlite
    .prepare(workspaceSql.upsert)
    .run(
      write.id,
      write.serverId,
      write.projectId,
      request.name,
      write.handle,
      request.hasCustomName ? 1 : 0,
      write.stamp === null ? 0 : 1,
      write.stamp,
      request.createdAt ?? write.now,
      write.position,
      serializeLabels(request.labels),
      request.labels === undefined ? 0 : 1,
      write.now
    )
}

const workspaceUpdateParams = (
  id: string,
  existing: WorkspaceRow,
  request: UpdateWorkspaceRequest,
  stamp: string | null
): ReadonlyArray<string | number | null> => [
  request.name ?? existing.name,
  (request.hasCustomName ?? existing.has_custom_name === 1) ? 1 : 0,
  stamp === null ? 0 : 1,
  stamp,
  isoTimestamp(),
  request.sidebarOrder?.position ?? existing.sidebar_position,
  existing.sidebar_order_revision + (request.sidebarOrder === undefined ? 0 : 1),
  request.labels === undefined ? 0 : 1,
  serializeLabels(request.labels),
  id
]

const panesFrom = (select: Database.Statement, workspaceId: string) =>
  workspacePaneRows.all(select.all(workspaceId))

const sidebarPositionRows = rowReader({ sidebar_position: text })

const workspaceSelectSql = `select workspaces.*,
    checkouts.path as checkout_path,
    checkouts.git_branch as checkout_git_branch,
    checkouts.git_detached_head as checkout_git_detached_head,
    checkouts.git_pull_request as checkout_git_pull_request,
    checkouts.git_known as checkout_git_known
  from workspaces left join checkouts on checkouts.id = workspaces.default_checkout_id`

const workspaceSql = {
  byId: `${workspaceSelectSql} where workspaces.id = ?`,
  list: `${workspaceSelectSql} order by workspaces.sidebar_position, workspaces.id`,
  headPosition: "select sidebar_position from workspaces order by sidebar_position limit 1",
  upsert: `insert into workspaces (
                 id, server_id, project_id, name, handle, has_custom_name,
                 is_archived, archived_at, created_at, updated_at, sidebar_position,
                 labels
               ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, null, ?, ?)
               on conflict(id) do update set
                 project_id = excluded.project_id,
                 name = excluded.name,
                 handle = excluded.handle,
                 has_custom_name = excluded.has_custom_name,
                 is_archived = excluded.is_archived,
                 archived_at = excluded.archived_at,
                 labels = case when ? then excluded.labels else workspaces.labels end,
                 updated_at = ?`,
  update: `update workspaces set
               name = ?, has_custom_name = ?,
               is_archived = ?, archived_at = ?, updated_at = ?,
               sidebar_position = ?, sidebar_order_revision = ?,
               labels = case when ? then ? else labels end
             where id = ?`,
  delete: "delete from workspaces where id = ?",
  setDefaultCheckout: "update workspaces set default_checkout_id = ? where id = ?"
}

const orderedPanesSql =
  "select * from workspace_panes where workspace_id = ? order by position, created_at, id"
