import type { Project } from "@codevisor/api"
import { repoIdentityKey } from "@codevisor/api"
import { isBotFolder, isScratchFolder } from "@codevisor/db"
import type { CheckoutService } from "@codevisor/worktrees"

export const probeProject = async (
  checkouts: CheckoutService,
  serverId: string,
  project: Project
): Promise<Project> => {
  const isScratch = isScratchProject(project)
  const isBot = isBotProject(project)
  const local = new Set(
    await checkouts.existingDirectories(
      project.locations
        .filter((location) => location.serverId === serverId)
        .map((location) => location.folderPath)
    )
  )
  return {
    ...project,
    ...(() => {
      const repoKey = project.repoUrl === undefined ? undefined : repoIdentityKey(project.repoUrl)
      return repoKey === undefined ? {} : { repoKey }
    })(),
    locations: await Promise.all(
      project.locations.map(async (location) => {
        if (location.serverId !== serverId || !local.has(location.folderPath)) return location
        if (isScratch || isBot) return { ...location, isGitRepository: false }
        return { ...location, isGitRepository: await checkouts.isGitWorkTree(location.folderPath) }
      })
    ),
    ...(isScratch ? { isScratch: true } : {}),
    ...(isBot ? { isBot: true } : {})
  }
}

export const isScratchProject = (project: Project): boolean =>
  project.locations.some((location) => isScratchFolder(location.folderPath))

export const isBotProject = (project: Project): boolean =>
  project.locations.some((location) => isBotFolder(location.folderPath))
