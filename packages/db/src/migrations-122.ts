import type Database from "better-sqlite3"

import type { Migration } from "./migration-types.js"
import { nullable, rowReader, text } from "./row-reader.js"
import { projectHandleAllocator } from "./workspace-handles.js"

export const migrations122: ReadonlyArray<Migration> = [
  {
    id: 122,
    name: "give every workspace a stable handle",
    leavesNothingBehind: true,
    sql: `
      alter table workspaces add column handle text not null default '';
      create unique index workspace_handles on workspaces(project_id, handle) where handle <> '';
    `,
    run: backfillHandles
  }
]

function backfillHandles(sqlite: Database.Database): void {
  const update = sqlite.prepare("update workspaces set handle = ? where id = ?")
  const missing = workspaceRows.all(sqlite.prepare(missingHandlesSql).all())
  for (const [projectId, workspaces] of Map.groupBy(missing, (row) => row.project_id)) {
    const allocate = projectHandleAllocator(sqlite, projectId)
    for (const workspace of workspaces) {
      update.run(allocate(workspace.id, workspace.worktree_name), workspace.id)
    }
  }
}

const workspaceRows = rowReader({ id: text, project_id: text, worktree_name: nullable(text) })

const missingHandlesSql = `select w.id, w.project_id,
    coalesce(main.worktree_name, root.worktree_name) as worktree_name
  from workspaces w
  left join sessions s on s.id = w.main_session_id
  left join checkouts main on main.id = s.checkout_id
  left join checkouts root on root.id = w.default_checkout_id
  where w.handle = ''
  order by coalesce(main.worktree_name, root.worktree_name) is null, w.is_archived, w.created_at, w.id`
