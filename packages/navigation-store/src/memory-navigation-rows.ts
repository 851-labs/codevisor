import { Effect } from "effect"

import type {
  CheckoutRow,
  NavigationRows,
  SessionPlaceRow,
  StoredPane,
  StoredWorkspace,
  WorkspacePaneRow,
  WorkspaceRow
} from "./navigation-rows.js"
import { compareBy } from "./order.js"

export interface MemoryWorktree {
  readonly id: string
  readonly project_id: string
  readonly server_id: string
  readonly name: string
}

export interface MemoryNavigation {
  readonly workspaces: Map<string, StoredWorkspace>
  readonly panes: Map<string, StoredPane>
  readonly checkouts: Array<CheckoutRow>
  readonly sessions: Map<string, SessionPlaceRow>
  readonly worktrees: Array<MemoryWorktree>
}

export const emptyMemoryNavigation = (): MemoryNavigation => ({
  workspaces: new Map(),
  panes: new Map(),
  checkouts: [],
  sessions: new Map(),
  worktrees: []
})

const workspaceOrder = compareBy<WorkspaceRow>(
  (row) => row.sidebar_position,
  (row) => row.id
)

const paneOrder = compareBy<WorkspacePaneRow>(
  (row) => row.position,
  (row) => row.created_at,
  (row) => row.id
)

const checkoutOrder = compareBy<CheckoutRow>(
  (row) => row.created_at,
  (row) => row.id
)

const sessionOrder = compareBy<SessionPlaceRow>(
  (row) => (row.origin === "codevisor" ? "0" : "1"),
  (row) => row.created_at,
  (row) => row.id
)

const withCheckout = (state: MemoryNavigation, row: StoredWorkspace): WorkspaceRow => {
  const checkout = state.checkouts.find((candidate) => candidate.id === row.default_checkout_id)
  return {
    ...row,
    checkout_path: checkout?.path ?? null,
    checkout_git_branch: checkout?.git_branch ?? null,
    checkout_git_detached_head: checkout?.git_detached_head ?? null,
    checkout_git_pull_request: checkout?.git_pull_request ?? null,
    checkout_git_known: checkout?.git_known ?? null
  }
}

const deleteWorkspaceRows = (state: MemoryNavigation, id: string): boolean => {
  if (!state.workspaces.has(id)) return false
  for (const session of state.sessions.values()) {
    if (session.workspace_id === id) {
      throw new Error("FOREIGN KEY constraint failed")
    }
  }
  state.workspaces.delete(id)
  for (const pane of state.panes.values()) {
    if (pane.workspace_id === id) state.panes.delete(pane.id)
  }
  return true
}

const requireWorkspace = (state: MemoryNavigation, workspaceId: string | null | undefined) => {
  if (workspaceId != null && !state.workspaces.has(workspaceId)) {
    throw new Error("FOREIGN KEY constraint failed")
  }
}

export const memoryNavigationRows = (state: MemoryNavigation): NavigationRows => ({
  workspace: (id) =>
    Effect.sync(() => {
      const row = state.workspaces.get(id)
      return row === undefined ? undefined : withCheckout(state, row)
    }),
  workspaces: Effect.sync(() =>
    [...state.workspaces.values()].map((row) => withCheckout(state, row)).toSorted(workspaceOrder)
  ),
  storedWorkspace: (id) => Effect.sync(() => state.workspaces.get(id)),
  putWorkspace: (row) =>
    Effect.sync(() => {
      state.workspaces.set(row.id, row)
    }),
  deleteWorkspace: (id) => Effect.sync(() => deleteWorkspaceRows(state, id)),

  pane: (id) => Effect.sync(() => state.panes.get(id)),
  panes: Effect.sync(() => [...state.panes.values()].toSorted(paneOrder)),
  putPane: (row) =>
    Effect.sync(() => {
      requireWorkspace(state, row.workspace_id)
      state.panes.set(row.id, row)
    }),
  deletePane: (id) =>
    Effect.sync(() => {
      state.panes.delete(id)
    }),

  checkouts: Effect.sync(() => state.checkouts.toSorted(checkoutOrder)),
  checkoutAt: (serverId, path) =>
    Effect.sync(() =>
      state.checkouts.find(
        (row) => row.server_id === serverId && row.path === path && row.retired_at == null
      )
    ),
  insertCheckout: (checkout) =>
    Effect.sync(() => {
      state.checkouts.push({
        ...checkout,
        git_branch: null,
        git_detached_head: null,
        git_pull_request: null,
        git_known: 0,
        updated_at: null,
        retired_at: null
      })
    }),
  worktreeId: (projectId, serverId, name) =>
    Effect.sync(
      () =>
        state.worktrees.find(
          (row) => row.project_id === projectId && row.server_id === serverId && row.name === name
        )?.id ?? null
    ),

  session: (id) => Effect.sync(() => state.sessions.get(id)),
  sessionsIn: (workspaceId) =>
    Effect.sync(() =>
      [...state.sessions.values()]
        .filter((row) => row.workspace_id === workspaceId)
        .toSorted(sessionOrder)
    ),
  changeSession: (id, change) =>
    Effect.sync(() => {
      const session = state.sessions.get(id)
      if (session === undefined) return
      requireWorkspace(state, change.workspace_id)
      const defined = Object.fromEntries(
        Object.entries(change).filter(([, value]) => value !== undefined)
      )
      state.sessions.set(id, { ...session, ...defined })
    })
})
