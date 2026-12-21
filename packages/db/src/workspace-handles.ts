import { availableProductionWorktreeName, productionFoodWorktreeNames } from "@codevisor/worktrees"
import type Database from "better-sqlite3"

import { isUuid } from "./ids.js"
import { rowReader, text } from "./row-reader.js"

export const projectHandles = (sqlite: Database.Database, projectId: string): Array<string> =>
  handleRows.all(sqlite.prepare(handleSql.handles).all(projectId)).map((row) => row.handle)

export const projectHandleAllocator = (sqlite: Database.Database, projectId: string) => {
  const assigned = new Set(projectHandles(sqlite, projectId))
  const reserved = new Set([...assigned, ...worktreeNames(sqlite, projectId)])

  return (id: string, worktreeName?: string | null): string => {
    let handle = worktreeName?.trim()
    if (!handle || assigned.has(handle)) handle = availableHandle(id, reserved)
    assigned.add(handle)
    reserved.add(handle)
    return handle
  }
}

const availableHandle = (id: string, reserved: ReadonlySet<string>): string => {
  if (isUuid(id)) {
    const index = Number.parseInt(id.slice(-8), 16) % productionFoodWorktreeNames.length
    const preferred = productionFoodWorktreeNames[index]!
    if (!reserved.has(preferred)) return preferred
  }
  return availableProductionWorktreeName(reserved)
}

const worktreeNames = (sqlite: Database.Database, projectId: string): Array<string> =>
  handleRows.all(sqlite.prepare(handleSql.worktrees).all(projectId)).map((row) => row.handle)

const handleRows = rowReader({ handle: text })

const handleSql = {
  handles: "select handle from workspaces where project_id = ? and handle <> ''",
  worktrees: "select name as handle from worktrees where project_id = ?"
}
