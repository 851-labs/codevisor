import type { TerminalActivity } from "@codevisor/api"
import type { Effect } from "effect"

export interface WorkspaceRow {
  readonly sidebar_position: string
  readonly sidebar_order_revision: number
  readonly id: string
  readonly server_id: string
  readonly project_id: string
  readonly name: string
  readonly has_custom_name: number
  readonly is_archived: number
  readonly archived_at: string | null
  readonly created_at: string
  readonly updated_at: string | null
  readonly labels?: string | null
  readonly main_session_id?: string | null
  readonly default_checkout_id?: string | null
  readonly checkout_path?: string | null
  readonly checkout_git_branch?: string | null
  readonly checkout_git_detached_head?: string | null
  readonly checkout_git_pull_request?: string | null
  readonly checkout_git_known?: number | null
}

export interface WorkspacePaneRow {
  readonly id: string
  readonly workspace_id: string
  readonly provider_id: string
  readonly pane_type: string
  readonly title: string
  readonly resource_kind: string | null
  readonly resource_id: string | null
  readonly resource_server_id?: string | null
  readonly checkout_id?: string | null
  readonly metadata: string | null
  readonly live_title: string | null
  readonly terminal_activity: TerminalActivity | null
  readonly revision: number
  readonly position: string
  readonly created_at: string
  readonly updated_at: string | null
}

export interface CheckoutRow {
  readonly id: string
  readonly server_id: string
  readonly project_id: string
  readonly worktree_id: string | null
  readonly worktree_name: string | null
  readonly path: string
  readonly git_branch: string | null
  readonly git_detached_head: string | null
  readonly git_pull_request: string | null
  readonly git_known: number
  readonly created_at: string
  readonly updated_at: string | null
  readonly retired_at?: string | null
}

export interface SessionPlaceRow {
  readonly id: string
  readonly project_id: string
  readonly workspace_id: string | null
  readonly title: string
  readonly title_is_user_set: number
  readonly origin: string
  readonly is_archived: number
  readonly archived_at: string | null
  readonly created_at: string
  readonly checkout_id: string | null
}

export interface StoredWorkspace {
  readonly id: string
  readonly server_id: string
  readonly project_id: string
  readonly name: string
  readonly has_custom_name: number
  readonly is_archived: number
  readonly archived_at: string | null
  readonly created_at: string
  readonly updated_at: string | null
  readonly sidebar_position: string
  readonly sidebar_order_revision: number
  readonly labels: string | null
  readonly main_session_id: string | null
  readonly default_checkout_id: string | null
}

export interface StoredPane {
  readonly id: string
  readonly workspace_id: string
  readonly provider_id: string
  readonly pane_type: string
  readonly title: string
  readonly resource_kind: string | null
  readonly resource_id: string | null
  readonly resource_server_id: string | null
  readonly checkout_id: string | null
  readonly metadata: string | null
  readonly live_title: string | null
  readonly terminal_activity: TerminalActivity | null
  readonly revision: number
  readonly position: string
  readonly created_at: string
  readonly updated_at: string | null
}

export interface CheckoutInsert {
  readonly id: string
  readonly server_id: string
  readonly project_id: string
  readonly worktree_id: string | null
  readonly worktree_name: string | null
  readonly path: string
  readonly created_at: string
}

export interface SessionPlaceChange {
  readonly workspace_id?: string | null
  readonly title?: string
  readonly title_is_user_set?: number
  readonly is_archived?: number
  readonly archived_at?: string | null
}

type Op<A> = Effect.Effect<A>

export interface NavigationRows {
  readonly workspace: (id: string) => Op<WorkspaceRow | undefined>
  readonly workspaces: Op<ReadonlyArray<WorkspaceRow>>
  readonly storedWorkspace: (id: string) => Op<StoredWorkspace | undefined>
  readonly putWorkspace: (row: StoredWorkspace) => Op<void>
  readonly deleteWorkspace: (id: string) => Op<boolean>

  readonly pane: (id: string) => Op<WorkspacePaneRow | undefined>
  readonly panes: Op<ReadonlyArray<WorkspacePaneRow>>
  readonly putPane: (row: StoredPane) => Op<void>
  readonly deletePane: (id: string) => Op<void>

  readonly checkouts: Op<ReadonlyArray<CheckoutRow>>
  readonly checkoutAt: (serverId: string, path: string) => Op<CheckoutRow | undefined>
  readonly insertCheckout: (checkout: CheckoutInsert) => Op<void>
  readonly worktreeId: (projectId: string, serverId: string, name: string) => Op<string | null>

  readonly session: (id: string) => Op<SessionPlaceRow | undefined>
  readonly sessionsIn: (workspaceId: string) => Op<ReadonlyArray<SessionPlaceRow>>
  readonly changeSession: (id: string, change: SessionPlaceChange) => Op<void>
}
