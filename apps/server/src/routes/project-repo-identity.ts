import type { Project } from "@codevisor/api"
import { isManagedFolder, type CodevisorDatabaseService } from "@codevisor/db"
import type { CheckoutService } from "@codevisor/worktrees"

import {
  appendAndPublish,
  run,
  swallowError,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"

export type RepoIdentityServices = Pick<CodevisorServerServices, "db" | "checkouts">

const discoveryTtlMs = 60_000
const discovered = new Map<string, { readonly url: string | undefined; readonly at: number }>()

export const resetRepoUrlDiscoveryCache = (): void => {
  discovered.clear()
}

export const discoverRepoUrl = async (
  checkouts: CheckoutService,
  folderPath: string,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> => {
  const cached = discovered.get(folderPath)
  const now = Date.now()
  if (cached !== undefined && now - cached.at < discoveryTtlMs) {
    return cached.url
  }
  const url = await checkouts.gitRemoteUrl(folderPath, env)
  discovered.set(folderPath, { url, at: now })
  return url
}

const changedRepoUrl = (url: string | undefined, project: Project): string | undefined => {
  if (url === undefined || url === project.repoUrl) return undefined
  return url
}

export const reconcileProjectRepoUrls = async (
  { db, checkouts }: RepoIdentityServices,
  serverId: string,
  projects: ReadonlyArray<Project>,
  env?: NodeJS.ProcessEnv,
  fanout?: EventFanout
): Promise<ReadonlyArray<Project>> => {
  const results = [...projects]
  const reconcile = async (project: Project): Promise<Project> => {
    const location = project.locations.find((candidate) => candidate.serverId === serverId)
    if (location === undefined || isManagedFolder(location.folderPath)) {
      return project
    }
    const exists = (await checkouts.existingDirectories([location.folderPath])).length > 0
    const isGitRepository = exists && (await checkouts.isGitWorkTree(location.folderPath))
    let url: string | undefined
    if (isGitRepository) url = await discoverRepoUrl(checkouts, location.folderPath, env)
    const locationChanged = isGitRepository !== location.isGitRepository
    const changedUrl = changedRepoUrl(url, project)
    if (!locationChanged && changedUrl === undefined) return project
    try {
      if (locationChanged) await run(db.setProjectLocationGitState(location.id, isGitRepository))
      let base: Project
      if (changedUrl !== undefined) base = await run(db.setProjectRepoUrl(project.id, changedUrl))
      else base = project
      const updated = {
        ...base,
        locations: project.locations.map((value) =>
          value.id === location.id ? { ...value, isGitRepository } : value
        )
      }
      if (fanout !== undefined) {
        await appendAndPublish(db, fanout, "project.updated", updated.id, updated).catch(
          swallowError
        )
      }
      return updated
    } catch {
      /* v8 ignore next */
      return project
    }
  }
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < projects.length) {
      const index = next++
      results[index] = await reconcile(projects[index]!)
    }
  }
  await Promise.all([worker(), worker()])
  return results
}

const refreshes = new WeakMap<CodevisorDatabaseService, Promise<void>>()
export const backfillProjectRepoUrls = async (
  services: RepoIdentityServices,
  serverId: string,
  fanout: EventFanout
): Promise<void> => {
  const { db } = services
  const running = refreshes.get(db)
  if (running !== undefined) return running
  const task = (async () => {
    const projects = await run(db.listProjects)
    const env = await services.checkouts.gitEnvironment()
    await reconcileProjectRepoUrls(services, serverId, projects, env, fanout)
  })()
  refreshes.set(db, task)
  try {
    await task
  } finally {
    refreshes.delete(db)
  }
}
