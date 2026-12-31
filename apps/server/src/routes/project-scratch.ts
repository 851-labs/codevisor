import type { IncomingMessage, ServerResponse } from "node:http"

import {
  CreateScratchProjectRequest as CreateScratchProjectRequestSchema,
  type Project
} from "@codevisor/api"
import {
  legacyScratchWorkspacesRoot,
  scratchWorkspacePath,
  scratchWorkspacesRoot
} from "@codevisor/db"

import {
  appendAndPublish,
  HttpFailure,
  readSchema,
  run,
  writeJson,
  type CodevisorServerConfig,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"
import { requireStorage } from "../storage/storage-connection.js"
import { probeProject } from "./project-probe.js"

const allocateScratchWorkspaceFolder = async (
  services: CodevisorServerServices,
  config: CodevisorServerConfig
): Promise<string> => {
  requireStorage()
  const name = await services.checkouts.claimNamedFolder({
    root: scratchWorkspacesRoot(),
    alsoTakenIn: [legacyScratchWorkspacesRoot()],
    naming: { style: config.worktreeNameStyle }
  })
  /* v8 ignore next */
  if (name === undefined)
    throw new HttpFailure(500, "Could not allocate a scratch workspace folder")
  return name
}

const writeExistingScratchProject = async (
  services: CodevisorServerServices,
  serverId: string,
  requestedId: string,
  response: ServerResponse
): Promise<boolean> => {
  const existing = (await run(services.db.listProjects)).find(
    (candidate) => candidate.id.toLowerCase() === requestedId.toLowerCase()
  )
  if (existing === undefined) return false
  writeJson(response, 200, await probeProject(services.checkouts, serverId, existing))
  return true
}

export interface ScratchProjectDeps {
  readonly services: CodevisorServerServices
  readonly config: CodevisorServerConfig
  readonly fanout: EventFanout
}

export interface CreatedScratchProject {
  readonly project: Project
  readonly rollBack: () => Promise<void>
}

export const createScratchProject = async (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  fanout: EventFanout,
  serverId: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  const payload = await readSchema(request, CreateScratchProjectRequestSchema)
  const requestedId = payload.id
  if (
    requestedId !== undefined &&
    (await writeExistingScratchProject(services, serverId, requestedId, response))
  )
    return true
  const { project } = await newScratchProject({ services, config, fanout }, requestedId)
  writeJson(response, 201, await probeProject(services.checkouts, serverId, project))
  return true
}

export const newScratchProject = async (
  { services, config, fanout }: ScratchProjectDeps,
  id?: string
): Promise<CreatedScratchProject> => {
  const name = await allocateScratchWorkspaceFolder(services, config)
  const folderPath = scratchWorkspacePath(name)
  const project = await run(
    services.db.createProject({ ...(id === undefined ? {} : { id }), folderPath, name })
  )
  await appendAndPublish(services.db, fanout, "project.created", project.id, project)
  const rollBack = async () => {
    await run(services.db.deleteProject(project.id))
    await appendAndPublish(services.db, fanout, "project.deleted", project.id, { id: project.id })
    await services.checkouts.removeEmptyDirectory(folderPath)
  }
  return { project, rollBack }
}
