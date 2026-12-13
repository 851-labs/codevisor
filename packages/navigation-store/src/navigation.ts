import type {
  UpdateWorkspacePaneRequest,
  UpdateWorkspaceRequest,
  UpsertWorkspacePaneRequest
} from "@codevisor/api"
import { Effect } from "effect"

import { mainChatRules, type MainChatRules } from "./main-chat.js"
import type { NavigationRows, SessionPlaceRow } from "./navigation-rows.js"
import {
  deleteWorkspacePane,
  promoteWorkspacePaneToSession,
  reorderWorkspacePanes,
  updateWorkspacePane,
  upsertWorkspacePane,
  type PaneContext
} from "./panes.js"
import {
  followWorkspaceArchive,
  harnessTitle,
  placeSessionInNewWorkspace,
  deleteSessionPanes,
  setSessionWorkspace
} from "./sessions.js"
import {
  deleteWorkspace,
  updateWorkspace,
  upsertWorkspace,
  type UpsertWorkspaceRecord,
  type WorkspaceContext
} from "./workspaces.js"

export interface NavigationPlatform {
  readonly serverId: string
  readonly canonicalId: (id: string) => string
  readonly newId: () => string
  readonly now: () => string
  readonly clock: () => number
  readonly worktreeNameAt: (projectId: string, path: string) => string | undefined
  readonly projectExists: (projectId: string) => Effect.Effect<boolean>
  readonly afterWorkspaceArchive: (workspaceId: string, changedAt: string) => Effect.Effect<void>
}

export interface Navigation {
  readonly rows: NavigationRows
  readonly mainChat: MainChatRules
  readonly upsertWorkspace: (request: UpsertWorkspaceRecord) => ReturnType<typeof upsertWorkspace>
  readonly updateWorkspace: (
    id: string,
    request: UpdateWorkspaceRequest
  ) => ReturnType<typeof updateWorkspace>
  readonly deleteWorkspace: (id: string) => Effect.Effect<void>
  readonly upsertPane: (
    workspaceId: string,
    request: UpsertWorkspacePaneRequest
  ) => ReturnType<typeof upsertWorkspacePane>
  readonly updatePane: (
    workspaceId: string,
    paneId: string,
    request: UpdateWorkspacePaneRequest
  ) => ReturnType<typeof updateWorkspacePane>
  readonly deletePane: (workspaceId: string, paneId: string) => Effect.Effect<void>
  readonly promotePane: (
    workspaceId: string,
    paneId: string,
    sessionId: string,
    title: string
  ) => ReturnType<typeof promoteWorkspacePaneToSession>
  readonly reorderPanes: (
    workspaceId: string,
    paneIds: ReadonlyArray<string>
  ) => ReturnType<typeof reorderWorkspacePanes>
  readonly setSessionWorkspace: (
    sessionId: string,
    workspaceId: string | null | undefined
  ) => Effect.Effect<void>
  readonly placeSessionInNewWorkspace: (
    workspaceId: string,
    projectId: string,
    session: SessionPlaceRow,
    pane: { readonly id?: string | undefined; readonly title?: string | undefined } | undefined
  ) => ReturnType<typeof placeSessionInNewWorkspace>
  readonly sessionAdded: (session: SessionPlaceRow) => Effect.Effect<void>
  readonly deleteSessionPanes: (sessionId: string) => Effect.Effect<void>
  readonly sessionDeleted: (sessionId: string, workspaceId: string | null) => Effect.Effect<void>
  readonly harnessTitle: (sessionId: string, title: string) => Effect.Effect<boolean>
}

export const navigation = (rows: NavigationRows, platform: NavigationPlatform): Navigation => {
  const mainChat = mainChatRules(rows, platform.now)
  const panes: PaneContext = {
    rows,
    mainChat,
    canonicalId: platform.canonicalId,
    newId: platform.newId,
    now: platform.now,
    clock: platform.clock
  }
  const workspaces: WorkspaceContext = {
    ...panes,
    serverId: platform.serverId,
    worktreeNameAt: platform.worktreeNameAt,
    projectExists: platform.projectExists,
    archiveFollowed: (workspaceId, change, changedAt) =>
      Effect.andThen(
        followWorkspaceArchive(rows, workspaceId, change),
        platform.afterWorkspaceArchive(workspaceId, changedAt)
      )
  }
  const sessions = { ...panes, mainChat }
  return {
    rows,
    mainChat,
    upsertWorkspace: (request) => upsertWorkspace(workspaces, request),
    updateWorkspace: (id, request) => updateWorkspace(workspaces, id, request),
    deleteWorkspace: (id) => deleteWorkspace(workspaces, id),
    upsertPane: (workspaceId, request) => upsertWorkspacePane(panes, workspaceId, request),
    updatePane: (workspaceId, paneId, request) =>
      updateWorkspacePane(panes, workspaceId, paneId, request),
    deletePane: (workspaceId, paneId) => deleteWorkspacePane(panes, workspaceId, paneId),
    promotePane: (workspaceId, paneId, sessionId, title) =>
      promoteWorkspacePaneToSession(panes, workspaceId, paneId, sessionId, title),
    reorderPanes: (workspaceId, paneIds) => reorderWorkspacePanes(panes, workspaceId, paneIds),
    setSessionWorkspace: (sessionId, workspaceId) =>
      setSessionWorkspace(sessions, sessionId, workspaceId),
    placeSessionInNewWorkspace: (workspaceId, projectId, session, pane) =>
      placeSessionInNewWorkspace(sessions, workspaceId, projectId, session, pane),
    sessionAdded: mainChat.sessionAdded,
    deleteSessionPanes: (sessionId) => deleteSessionPanes(rows, sessionId),
    sessionDeleted: mainChat.sessionRemoved,
    harnessTitle: (sessionId, title) => harnessTitle(sessions, sessionId, title)
  }
}
