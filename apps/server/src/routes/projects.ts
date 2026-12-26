import type { IncomingMessage, ServerResponse } from "node:http"
import { homedir } from "node:os"
import { isAbsolute, relative, resolve } from "node:path"

import type { Project } from "@codevisor/api"
import {
  CreateProjectRequest as CreateProjectRequestSchema,
  UpdateProjectRequest as UpdateProjectRequestSchema
} from "@codevisor/api"
import { isScratchFolder, worktreesRoot } from "@codevisor/db"

import { eraseProjectChats } from "../chat-erasure.js"
import {
  appendAndPublish,
  archiveJobs,
  discardProjectWorktrees,
  assertLocationFolderExists,
  getProjectOrFail,
  HttpFailure,
  localLocationOrFail,
  matchRoute,
  readSchema,
  run,
  worktreeTrashRoot,
  writeJson,
  type CodevisorServerConfig,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"
import { assertNotOwnedByBot } from "./bot-guards.js"
import { routeProjectCloneAccess } from "./project-clone-access.js"
import { readCloneJob } from "./project-clone-jobs.js"
import { routeProjectCloneSettings } from "./project-clone-settings.js"
import { cancelProjectSetup, routeProjectFromGit } from "./project-clone.js"
import { addProject } from "./project-create.js"
import { probeProject } from "./project-probe.js"
import { projectRecommendationsForRequest } from "./project-recommendations.js"
import { routePublishProjectRemote } from "./project-remote.js"
import { reconcileProjectRepoUrls } from "./project-repo-identity.js"
import { readPushedBranch, restoreProjectWork } from "./project-saved-work.js"
import { createScratchProject } from "./project-scratch.js"
import { routeProjectSetupSource, routeReadProjectEnvFiles } from "./project-setup-source.js"
import { createProjectWorktree } from "./project-worktree-create.js"
import { routeWorktreeSetups } from "./project-worktree-setups.js"

export { probeProject } from "./project-probe.js"

export const routeProjects = async (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  fanout: EventFanout,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  const serverId = config.id
  if (request.method === "GET" && url.pathname === "/v1/projects")
    return listProjects(services, serverId, response)
  if (request.method === "GET" && url.pathname === "/v1/projects/recommendations") {
    writeJson(response, 200, await projectRecommendationsForRequest(services, url))
    return true
  }
  if (request.method === "POST" && url.pathname === "/v1/projects")
    return createProject(services, fanout, serverId, request, response)
  if (request.method === "POST" && url.pathname === "/v1/projects/from-git") {
    const { worktreeNameStyle } = config
    await routeProjectFromGit(
      { services, fanout, serverId, worktreeNameStyle },
      request,
      response,
      url.searchParams.get("background") === "1"
    )
    return true
  }
  if (request.method === "POST" && url.pathname === "/v1/projects/clone-access") {
    await routeProjectCloneAccess(services, request, response)
    return true
  }
  if (url.pathname === "/v1/projects/clone-settings") {
    await routeProjectCloneSettings(services.db, request, response)
    return true
  }
  const setupId = matchRoute(url.pathname, "/v1/projects/from-git/:id")
  if (setupId !== undefined && request.method === "GET") {
    readCloneJob(services, setupId, response)
    return true
  }
  if (setupId !== undefined && request.method === "DELETE") {
    if (!cancelProjectSetup(setupId)) {
      throw new HttpFailure(404, `No setup in progress for ${setupId}`)
    }
    response.writeHead(204).end()
    return true
  }
  const setupSourceId = matchRoute(url.pathname, "/v1/projects/:id/setup-source")
  if (setupSourceId !== undefined && request.method === "GET") {
    await routeProjectSetupSource(services, serverId, setupSourceId, response)
    return true
  }
  const remoteId = matchRoute(url.pathname, "/v1/projects/:id/remote")
  if (remoteId !== undefined && request.method === "POST") {
    await routePublishProjectRemote(services, fanout, serverId, remoteId, request, response)
    return true
  }
  const envFilesId = matchRoute(url.pathname, "/v1/projects/:id/env-files/read")
  if (envFilesId !== undefined && request.method === "POST") {
    await routeReadProjectEnvFiles(services, serverId, envFilesId, request, response)
    return true
  }
  if (request.method === "POST" && url.pathname === "/v1/projects/scratch")
    return createScratchProject(services, config, fanout, serverId, request, response)
  const worktreeSetup = routeWorktreeSetups({
    services,
    config,
    fanout,
    serverId,
    request,
    response,
    url
  })
  if (worktreeSetup !== undefined) return worktreeSetup

  const projectId = matchRoute(url.pathname, "/v1/projects/:id")
  if (projectId !== undefined && request.method === "PATCH")
    return updateProject(services, fanout, serverId, projectId, request, response)
  if (projectId !== undefined && request.method === "DELETE")
    return deleteProject(services, config, fanout, serverId, projectId, response, url)
  const pushedBranchProjectId = matchRoute(url.pathname, "/v1/projects/:id/pushed-branch")
  if (pushedBranchProjectId !== undefined && request.method === "GET")
    return readPushedBranch(services, serverId, pushedBranchProjectId, response)
  const savedWorkProjectId = matchRoute(url.pathname, "/v1/projects/:id/saved-work")
  if (savedWorkProjectId !== undefined && request.method === "PUT")
    return restoreProjectWork(services, serverId, savedWorkProjectId, request, response)
  const branchProjectId = matchRoute(url.pathname, "/v1/projects/:id/git/branches")
  if (branchProjectId !== undefined && request.method === "GET")
    return listProjectBranches(services, serverId, branchProjectId, response)
  const worktreeProjectId = matchRoute(url.pathname, "/v1/projects/:id/worktrees")
  if (worktreeProjectId !== undefined && request.method === "GET") {
    writeJson(response, 200, await run(services.db.listWorktrees(worktreeProjectId)))
    return true
  }
  if (worktreeProjectId !== undefined && request.method === "POST")
    return createProjectWorktree(
      services,
      config,
      fanout,
      serverId,
      worktreeProjectId,
      request,
      response
    )
  return false
}

const listProjects = async (
  services: CodevisorServerServices,
  serverId: string,
  response: ServerResponse
): Promise<boolean> => {
  const environment = await services.checkouts.gitEnvironment()
  const projects = await reconcileProjectRepoUrls(
    services,
    serverId,
    await run(services.db.listProjects),
    environment
  )
  writeJson(
    response,
    200,
    await Promise.all(
      projects.map((project) => probeProject(services.checkouts, serverId, project))
    )
  )
  return true
}

const createProject = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  const project = await addProject(
    services,
    fanout,
    await readSchema(request, CreateProjectRequestSchema)
  )
  writeJson(response, 201, await probeProject(services.checkouts, serverId, project))
  return true
}

const updateProject = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  projectId: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  const payload = await readSchema(request, UpdateProjectRequestSchema)
  const project = await run(services.db.updateProject(projectId, payload))
  await appendAndPublish(services.db, fanout, "project.updated", project.id, project)
  writeJson(response, 200, await probeProject(services.checkouts, serverId, project))
  return true
}

const retireEmptyScratchFolder = (
  services: CodevisorServerServices,
  folderPath: string
): Promise<void> => services.checkouts.removeEmptyDirectory(folderPath).catch(() => undefined)

const deleteProjectFolder = async (
  services: CodevisorServerServices,
  serverId: string,
  projectId: string,
  targets: ReadonlyArray<Project>,
  url: URL
): Promise<void> => {
  const folderPath = targets
    .flatMap((target) => target.locations)
    .find((location) => location.serverId === serverId)?.folderPath
  if (
    folderPath !== undefined &&
    url.searchParams.get("deleteFiles") === "true" &&
    isDeletableProjectFolder(folderPath)
  ) {
    const trashed = await services.checkouts.trashDirectory(folderPath, {
      trashRoot: worktreeTrashRoot(),
      id: `project-${projectId}`
    })
    archiveJobs(services).trackPurge(trashed)
  } else if (folderPath !== undefined && isScratchFolder(folderPath)) {
    await retireEmptyScratchFolder(services, folderPath)
  }
}

const deleteProject = async (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  fanout: EventFanout,
  serverId: string,
  projectId: string,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  await assertNotOwnedByBot(services, { projectId }, "delete this project")
  const targets = (await run(services.db.listProjects)).filter(
    (candidate) => candidate.id.toLowerCase() === projectId.toLowerCase()
  )
  for (const target of targets) await discardProjectWorktrees(services, config.id, target)
  await eraseProjectChats(services.db, projectId)
  await run(services.db.deleteProject(projectId))
  await appendAndPublish(services.db, fanout, "project.deleted", projectId, {
    id: projectId
  })
  await deleteProjectFolder(services, serverId, projectId, targets, url)
  writeJson(response, 204, undefined)
  return true
}

const listProjectBranches = async (
  services: CodevisorServerServices,
  serverId: string,
  branchProjectId: string,
  response: ServerResponse
): Promise<boolean> => {
  const project = await getProjectOrFail(services.db, branchProjectId)
  const location = localLocationOrFail(serverId, project)
  await assertLocationFolderExists(services.checkouts, location)
  if (!(await services.checkouts.isGitWorkTree(location.folderPath))) {
    throw new HttpFailure(422, `Project folder is not a git repository: ${location.folderPath}`)
  }
  const environment = await services.checkouts.gitEnvironment()
  writeJson(
    response,
    200,
    await services.checkouts.listProjectGitBranches(location.folderPath, environment)
  )
  return true
}

export const isDeletableProjectFolder = (folderPath: string): boolean => {
  if (!isAbsolute(folderPath)) return false
  const folder = resolve(folderPath)
  const contains = (path: string): boolean => {
    const inside = relative(folder, resolve(path))
    return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))
  }
  return ![homedir(), worktreesRoot()].some(contains)
}
