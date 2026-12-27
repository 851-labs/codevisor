import { isDeepStrictEqual } from "node:util"

import { sideDestination, verifySideDestination } from "./side-destination.mjs"
import { projectNavigation, workspaceTabLimit } from "./workspaces.mjs"

export class ChangedOwner extends Error {}

export function sideTargets(server, get) {
  const targets = new Map()
  return {
    register(row, navigation) {
      targets.delete(row.id)
      delete row.side_project
      if (!row.home?.folder || row.archived || row.tabs.length >= workspaceTabLimit) return
      try {
        const target = sideDestination(server, navigation, row.id)
        const owner = navigation.workspaces.find((w) => w.id === row.id)
        if (!owner || owner.mainSessionId !== row.home.id) return
        targets.set(row.id, target)
        row.side_project = target.project
      } catch {
        return
      }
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
