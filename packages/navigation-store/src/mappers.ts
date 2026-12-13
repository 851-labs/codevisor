import {
  GitPullRequest,
  type Checkout,
  type Workspace,
  type WorkspaceGit,
  type WorkspacePane
} from "@codevisor/api"
import { Schema } from "effect"

import type { CheckoutRow, WorkspacePaneRow, WorkspaceRow } from "./navigation-rows.js"

const parseJsonColumn = <S extends Schema.Constraint>(schema: S, raw: string): S["Type"] => {
  const parsed: unknown = JSON.parse(raw)
  Schema.asserts(schema, parsed)
  return parsed
}

export interface GitColumns {
  readonly git_branch?: string | null
  readonly git_detached_head?: string | null
  readonly git_pull_request?: string | null
  readonly git_known?: number
}

export const parseLabels = (
  raw: string | null | undefined
): Readonly<Record<string, string>> | undefined => {
  if (raw == null) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const entries = Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
    return entries.length === 0 ? undefined : Object.fromEntries(entries)
  } catch {
    return undefined
  }
}

export const serializeLabels = (
  labels: Readonly<Record<string, string>> | undefined
): string | null =>
  labels === undefined || Object.keys(labels).length === 0 ? null : JSON.stringify(labels)

const parsePullRequest = (raw: string | null | undefined): GitPullRequest | null => {
  if (raw == null) return null
  try {
    return parseJsonColumn(GitPullRequest, raw)
  } catch {
    return null
  }
}

const workspaceGitFromRow = (row: GitColumns): WorkspaceGit | undefined => {
  if (row.git_known !== 1) return undefined

  const git = {
    branch: row.git_branch ?? null,
    pullRequest: parsePullRequest(row.git_pull_request)
  }
  if (row.git_detached_head == null) return git

  return { ...git, detachedHead: row.git_detached_head }
}

const noGit: WorkspaceGit = { branch: null, pullRequest: null }

const workspaceGit = (row: WorkspaceRow): WorkspaceGit | undefined => {
  if (row.default_checkout_id == null) return noGit
  return workspaceGitFromRow({
    git_branch: row.checkout_git_branch ?? null,
    git_detached_head: row.checkout_git_detached_head ?? null,
    git_pull_request: row.checkout_git_pull_request ?? null,
    git_known: row.checkout_git_known ?? 0
  })
}

export const workspaceFromRow = (row: WorkspaceRow): Workspace => {
  const labels = parseLabels(row.labels)
  const git = workspaceGit(row)
  const rootDirectory = row.checkout_path ?? null
  return {
    sidebarPosition: row.sidebar_position,
    sidebarOrderRevision: row.sidebar_order_revision,
    id: row.id,
    serverId: row.server_id,
    projectId: row.project_id,
    name: row.name,
    hasCustomName: row.has_custom_name === 1,
    ...(rootDirectory === null ? {} : { rootDirectory }),
    isArchived: row.is_archived === 1,
    ...(row.archived_at === null ? {} : { archivedAt: row.archived_at }),
    createdAt: row.created_at,
    ...(row.updated_at === null ? {} : { updatedAt: row.updated_at }),
    ...(labels === undefined ? {} : { labels }),
    ...(git === undefined ? {} : { git }),
    ...(row.main_session_id == null ? {} : { mainSessionId: row.main_session_id }),
    ...(row.default_checkout_id == null ? {} : { defaultCheckoutId: row.default_checkout_id })
  }
}

export const checkoutFromRow = (row: CheckoutRow): Checkout => {
  const git = workspaceGitFromRow(row)
  return {
    id: row.id,
    serverId: row.server_id,
    projectId: row.project_id,
    path: row.path,
    ...(row.worktree_id === null ? {} : { worktreeId: row.worktree_id }),
    ...(row.worktree_name === null ? {} : { worktreeName: row.worktree_name }),
    ...(git === undefined ? {} : { git }),
    createdAt: row.created_at,
    ...(row.updated_at === null ? {} : { updatedAt: row.updated_at }),
    ...(row.retired_at == null ? {} : { retiredAt: row.retired_at })
  }
}

export const workspacePaneFromRow = (row: WorkspacePaneRow): WorkspacePane => ({
  id: row.id,
  workspaceId: row.workspace_id,
  providerId: row.provider_id,
  paneType: row.pane_type,
  title: row.title,
  ...(row.resource_kind === null ? {} : { resourceKind: row.resource_kind }),
  ...(row.resource_id === null ? {} : { resourceId: row.resource_id }),
  ...(row.resource_server_id == null ? {} : { resourceServerId: row.resource_server_id }),
  ...(row.checkout_id == null ? {} : { checkoutId: row.checkout_id }),
  ...(row.metadata === null ? {} : { metadata: row.metadata }),
  ...(row.live_title === null ? {} : { liveTitle: row.live_title }),
  ...(row.terminal_activity === null ? {} : { terminalActivity: row.terminal_activity }),
  revision: row.revision,
  ...(row.position === "" ? {} : { position: row.position }),
  createdAt: row.created_at,
  ...(row.updated_at === null ? {} : { updatedAt: row.updated_at })
})
