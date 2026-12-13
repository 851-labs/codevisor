import type {
  UpdateWorkspacePaneRequest,
  UpdateWorkspaceRequest,
  UpsertWorkspacePaneRequest,
  UpsertWorkspaceRequest,
  Workspace,
  WorkspacePane
} from "@codevisor/api"
import { Effect } from "effect"

import { isUuid } from "./ids.js"
import { workspaceFromRow, workspacePaneFromRow } from "./mappers.js"
import type { Navigation } from "./navigation.js"

export type RefusalStatus = 400 | 404 | 409

export class NavigationRefusal extends Error {
  override readonly name = "NavigationRefusal"

  constructor(
    readonly status: RefusalStatus,
    message: string
  ) {
    super(message)
  }
}

export type NavigationEvent =
  | { readonly kind: "workspace.updated"; readonly id: string; readonly payload: Workspace }
  | {
      readonly kind: "workspace.deleted"
      readonly id: string
      readonly payload: { readonly id: string }
    }
  | {
      readonly kind: "workspace.pane.updated"
      readonly id: string
      readonly payload: WorkspacePane
    }
  | {
      readonly kind: "workspace.pane.deleted"
      readonly id: string
      readonly payload: { readonly id: string; readonly workspaceId: string }
    }

export interface NavigationChange<A> {
  readonly value: A
  readonly events: ReadonlyArray<NavigationEvent>
}

export interface WorkspaceWrite {
  readonly workspace: Workspace
  readonly wasArchived: boolean
}

const sameId = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase()

const refuse = (status: RefusalStatus, message: string) =>
  Effect.die(new NavigationRefusal(status, message))

const paneUpdated = (pane: WorkspacePane): NavigationEvent => ({
  kind: "workspace.pane.updated",
  id: pane.id,
  payload: pane
})

const workspaceUpdated = (workspace: Workspace): NavigationEvent => ({
  kind: "workspace.updated",
  id: workspace.id,
  payload: workspace
})

const findWorkspace = (nav: Navigation, workspaceId: string) =>
  Effect.map(nav.rows.workspaces, (rows) => rows.find((row) => sameId(row.id, workspaceId)))

const requireWorkspace = (nav: Navigation, workspaceId: string, message?: string) =>
  Effect.flatMap(findWorkspace(nav, workspaceId), (row) =>
    row === undefined
      ? refuse(404, message ?? `Workspace not found: ${workspaceId}`)
      : Effect.succeed(row)
  )

const findPane = (nav: Navigation, workspaceId: string, paneId: string) =>
  Effect.map(nav.rows.panes, (rows) =>
    rows.find((row) => sameId(row.id, paneId) && sameId(row.workspace_id, workspaceId))
  )

export const checkBodyId = (
  resource: string,
  body: { readonly id?: string | undefined },
  pathId: string
): void => {
  if (body.id !== undefined && !sameId(body.id, pathId)) {
    throw new NavigationRefusal(
      400,
      `${resource} id in the body (${body.id}) does not match the path (${pathId})`
    )
  }
}

export const putPane = (
  nav: Navigation,
  workspaceId: string,
  paneId: string,
  body: UpsertWorkspacePaneRequest
) =>
  Effect.gen(function* () {
    if (!isUuid(paneId)) return yield* refuse(400, `Pane id must be a UUID: ${paneId}`)
    checkBodyId("Pane", body, paneId)
    yield* requireWorkspace(nav, workspaceId)
    const pane = workspacePaneFromRow(yield* nav.upsertPane(workspaceId, { ...body, id: paneId }))
    return { value: pane, events: [paneUpdated(pane)] } satisfies NavigationChange<WorkspacePane>
  })

export const patchPane = (
  nav: Navigation,
  workspaceId: string,
  paneId: string,
  body: UpdateWorkspacePaneRequest
) =>
  Effect.gen(function* () {
    if ((yield* findPane(nav, workspaceId, paneId)) === undefined) {
      return yield* refuse(404, `Workspace pane not found: ${paneId}`)
    }
    const pane = workspacePaneFromRow(yield* nav.updatePane(workspaceId, paneId, body))
    return { value: pane, events: [paneUpdated(pane)] } satisfies NavigationChange<WorkspacePane>
  })

export const reorderPanes = (
  nav: Navigation,
  workspaceId: string,
  paneIds: ReadonlyArray<string>
) =>
  Effect.gen(function* () {
    yield* requireWorkspace(nav, workspaceId)
    const panes = (yield* nav.reorderPanes(workspaceId, paneIds)).map(workspacePaneFromRow)
    return {
      value: panes,
      events: panes.map(paneUpdated)
    } satisfies NavigationChange<ReadonlyArray<WorkspacePane>>
  })

export const closePane = (nav: Navigation, workspaceId: string, paneId: string) =>
  Effect.gen(function* () {
    const none: NavigationChange<void> = { value: undefined, events: [] }
    if ((yield* findWorkspace(nav, workspaceId)) === undefined) return none
    yield* nav.deletePane(workspaceId, paneId)
    const deleted: NavigationEvent = {
      kind: "workspace.pane.deleted",
      id: paneId,
      payload: { id: paneId, workspaceId }
    }
    return { value: undefined, events: [deleted] } satisfies NavigationChange<void>
  })

export const checkPanePromotion = (
  nav: Navigation,
  workspaceId: string,
  paneId: string,
  chatProjectId: string
) =>
  Effect.gen(function* () {
    const workspace = yield* requireWorkspace(nav, workspaceId, "Workspace not found")
    if ((yield* findPane(nav, workspaceId, paneId)) === undefined) {
      yield* refuse(404, "Workspace pane not found")
    }
    checkSameProject(workspace.project_id, chatProjectId)
  })

export const promotePane = (
  nav: Navigation,
  workspaceId: string,
  paneId: string,
  chat: { readonly id: string; readonly title: string },
  requestedTitle: string | undefined
) =>
  Effect.gen(function* () {
    const title = requestedTitle ?? (chat.title || "New Chat")
    const pane = workspacePaneFromRow(yield* nav.promotePane(workspaceId, paneId, chat.id, title))
    return { value: pane, events: [paneUpdated(pane)] } satisfies NavigationChange<WorkspacePane>
  })

export const putWorkspace = (nav: Navigation, workspaceId: string, body: UpsertWorkspaceRequest) =>
  Effect.gen(function* () {
    checkBodyId("Workspace", body, workspaceId)
    const wasArchived = (yield* findWorkspace(nav, workspaceId))?.is_archived === 1
    const workspace = workspaceFromRow(yield* nav.upsertWorkspace({ ...body, id: workspaceId }))
    return {
      value: { workspace, wasArchived },
      events: [workspaceUpdated(workspace)]
    } satisfies NavigationChange<WorkspaceWrite>
  })

export const patchWorkspace = (
  nav: Navigation,
  workspaceId: string,
  body: UpdateWorkspaceRequest
) =>
  Effect.gen(function* () {
    const existing = yield* requireWorkspace(nav, workspaceId)
    const workspace = workspaceFromRow(yield* nav.updateWorkspace(workspaceId, body))
    return {
      value: { workspace, wasArchived: existing.is_archived === 1 },
      events: [workspaceUpdated(workspace)]
    } satisfies NavigationChange<WorkspaceWrite>
  })

export const archiveForRemoval = (nav: Navigation, workspaceId: string) =>
  Effect.gen(function* () {
    if ((yield* findWorkspace(nav, workspaceId)) === undefined) {
      return { value: undefined, events: [] } satisfies NavigationChange<undefined>
    }
    const workspace = workspaceFromRow(
      yield* nav.updateWorkspace(workspaceId, { isArchived: true })
    )
    return {
      value: workspace,
      events: [workspaceUpdated(workspace)]
    } satisfies NavigationChange<Workspace>
  })

export const removeArchivedWorkspace = (nav: Navigation, workspaceId: string) =>
  Effect.gen(function* () {
    const sessions = yield* nav.rows.sessionsIn(workspaceId.toLowerCase())
    for (const session of sessions) yield* nav.setSessionWorkspace(session.id, null)
    yield* nav.deleteWorkspace(workspaceId)
    const deleted: NavigationEvent = {
      kind: "workspace.deleted",
      id: workspaceId,
      payload: { id: workspaceId }
    }
    return { value: undefined, events: [deleted] } satisfies NavigationChange<void>
  })

export interface WorkspaceDefaults {
  readonly name: string
  readonly rootDirectory?: string | undefined
  readonly sidebarOrderHead?: string | undefined
  readonly sidebarPosition?: string | undefined
}

export const checkWorkspaceProject = (nav: Navigation, workspaceId: string, projectId: string) =>
  Effect.gen(function* () {
    const existing = yield* findWorkspace(nav, workspaceId)
    if (existing === undefined) return false
    if (!sameId(existing.project_id, projectId)) {
      return yield* refuse(
        409,
        `Workspace ${workspaceId} belongs to project ${existing.project_id}, not ${projectId}`
      )
    }
    return true
  })

export const ensureWorkspace = (
  nav: Navigation,
  workspaceId: string,
  projectId: string,
  defaults: WorkspaceDefaults
) =>
  Effect.gen(function* () {
    if (yield* checkWorkspaceProject(nav, workspaceId, projectId)) {
      return { value: undefined, events: [] } satisfies NavigationChange<undefined>
    }
    const workspace = workspaceFromRow(
      yield* nav.upsertWorkspace({
        ...(defaults.sidebarOrderHead === undefined
          ? {}
          : { sidebarOrderHead: defaults.sidebarOrderHead }),
        ...(defaults.sidebarPosition === undefined
          ? {}
          : { sidebarPosition: defaults.sidebarPosition }),
        id: workspaceId.toLowerCase(),
        projectId,
        name: defaults.name,
        hasCustomName: false,
        ...(defaults.rootDirectory === undefined ? {} : { rootDirectory: defaults.rootDirectory })
      })
    )
    return {
      value: workspace,
      events: [workspaceUpdated(workspace)]
    } satisfies NavigationChange<Workspace>
  })

export const requireWorkspaceId = (workspace: { readonly id?: string | undefined }): string => {
  if (workspace.id === undefined) throw new NavigationRefusal(400, "Workspace id is required")
  return workspace.id.toLowerCase()
}

export const checkSameProject = (workspaceProjectId: string, chatProjectId: string): void => {
  if (!sameId(workspaceProjectId, chatProjectId)) {
    throw new NavigationRefusal(409, "Chat and workspace must belong to the same project")
  }
}
