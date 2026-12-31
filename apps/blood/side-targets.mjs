import { isDeepStrictEqual } from "node:util"

import { sideDestination, verifySideDestination } from "./side-destination.mjs"
import { projectNavigation, workspaceTabLimit } from "./workspaces.mjs"

export class ChangedOwner extends Error {}

export function sideTargets(server, get, endpoint) {
  const targets = new Map()
  function inspect(row, navigation) {
    delete row.side_project
    if (!row.home?.folder || row.archived) return undefined
    try {
      const target = sideDestination(server, navigation, row.id, endpoint)
      if (target.main !== row.home.id) return undefined
      if (row.tabs.length < workspaceTabLimit) row.side_project = target.project
      const prior = targets.get(row.id)
      return isDeepStrictEqual(target, prior) ? prior : target
    } catch {
      return undefined
    }
  }
  return {
    register(row, navigation) {
      const target = inspect(row, navigation)
      if (target) targets.set(row.id, target)
      else targets.delete(row.id)
    },
    stage(rows, navigation) {
      const fresh = new Map()
      for (const row of rows) {
        const target = inspect(row, navigation)
        if (target) fresh.set(row.id, target)
      }
      return () => {
        targets.clear()
        for (const [id, target] of fresh) targets.set(id, target)
      }
    },
    has(workspace) {
      return targets.has(workspace)
    },
    remove(id) {
      targets.delete(id)
    },
    lookup({ project, workspace }) {
      const target = targets.get(workspace)
      if (!target || target.project !== project) throw new Error("Side chat unavailable")
      return target
    },
    requireRoom(target, navigation) {
      const { workspaces } = projectNavigation({ id: target.server }, navigation)
      const row = workspaces.find((item) => item.id === target.workspace)
      if (!row || row.home?.id !== target.main || row.tabs.length >= workspaceTabLimit)
        throw new ChangedOwner("No space for a side chat")
    },
    async verify(target, navigation, expectedWorktree) {
      let offline = false
      try {
        if (targets.get(target.workspace) !== target) throw new Error("Workspace closed")
        const worktree = await verifySideDestination(target, navigation, async (route) => {
          try {
            return await get(route)
          } catch (error) {
            offline = true
            throw error
          }
        })
        if (
          targets.get(target.workspace) !== target ||
          (expectedWorktree && !isDeepStrictEqual(worktree, expectedWorktree))
        )
          throw new Error("Workspace changed")
        return worktree
      } catch (cause) {
        if (offline) throw cause
        throw new ChangedOwner("Workspace is no longer available", { cause })
      }
    }
  }
}
