const workspaceSelect = `select workspaces.*,
    checkouts.path as checkout_path,
    checkouts.git_branch as checkout_git_branch,
    checkouts.git_detached_head as checkout_git_detached_head,
    checkouts.git_pull_request as checkout_git_pull_request,
    checkouts.git_known as checkout_git_known
  from workspaces left join checkouts on checkouts.id = workspaces.default_checkout_id`

const workspaceColumns = [
  "server_id",
  "project_id",
  "name",
  "has_custom_name",
  "is_archived",
  "archived_at",
  "created_at",
  "updated_at",
  "sidebar_position",
  "sidebar_order_revision",
  "labels",
  "main_session_id",
  "default_checkout_id"
] as const

const paneColumns = [
  "workspace_id",
  "provider_id",
  "pane_type",
  "title",
  "resource_kind",
  "resource_id",
  "resource_server_id",
  "checkout_id",
  "metadata",
  "live_title",
  "terminal_activity",
  "revision",
  "position",
  "created_at",
  "updated_at"
] as const

const upsert = (table: string, columns: ReadonlyArray<string>): string =>
  `insert into ${table} (id, ${columns.join(", ")})
     values (@id, ${columns.map((column) => `@${column}`).join(", ")})
     on conflict(id) do update set
       ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`

export const navigationSql = {
  workspace: `${workspaceSelect} where workspaces.id = ?`,
  workspaces: `${workspaceSelect} order by workspaces.sidebar_position, workspaces.id`,
  storedWorkspace: `select id, ${workspaceColumns.join(", ")} from workspaces where id = ?`,
  putWorkspace: upsert("workspaces", workspaceColumns),
  deleteWorkspace: "delete from workspaces where id = ?",
  pane: "select * from workspace_panes where id = ?",
  panes: "select * from workspace_panes order by position, created_at, id",
  putPane: upsert("workspace_panes", paneColumns),
  deletePane: "delete from workspace_panes where id = ?",
  checkouts: "select * from checkouts order by created_at, id",
  checkoutAt: "select * from checkouts where server_id = ? and path = ? and retired_at is null",
  insertCheckout: `insert into checkouts (
      id, server_id, project_id, worktree_id, worktree_name, path, created_at
    ) values (@id, @server_id, @project_id, @worktree_id, @worktree_name, @path, @created_at)`,
  worktreeId: "select id from worktrees where project_id = ? and server_id = ? and name = ?",
  session: `select id, project_id, workspace_id, title, title_is_user_set, origin, is_archived,
      archived_at, created_at, checkout_id from sessions where id = ?`,
  sessionsIn: `select id, project_id, workspace_id, title, title_is_user_set, origin, is_archived,
      archived_at, created_at, checkout_id from sessions where workspace_id = ?
      order by origin <> 'codevisor', created_at, id`,
  project: "select id from projects where id = ? collate nocase"
}
