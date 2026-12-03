import type { IncomingMessage, ServerResponse } from "node:http"

import type { Project, ProjectLocation, ProjectSetupSource } from "@codevisor/api"
import { ReadProjectEnvFilesRequest as ReadProjectEnvFilesRequestSchema } from "@codevisor/api"
import { EnvFileError } from "@codevisor/worktrees"

import {
  existingDirectoryIn,
  getProjectOrFail,
  HttpFailure,
  localLocationOrFail,
  readSchema,
  writeJson,
  type CodevisorServerServices
} from "../server-context.js"

export const gitEnvironment = (services: CodevisorServerServices): Promise<NodeJS.ProcessEnv> =>
  services.checkouts.gitEnvironment()

export const localFolderOrFail = async (
  services: CodevisorServerServices,
  serverId: string,
  projectId: string
): Promise<{ project: Project; location: ProjectLocation; folderPath: string }> => {
  const project = await getProjectOrFail(services.db, projectId)
  const location = localLocationOrFail(serverId, project)
  const folderPath = location.folderPath
  if ((await existingDirectoryIn(services.checkouts, folderPath)) === undefined) {
    throw new HttpFailure(404, `Project folder is missing on this machine: ${folderPath}`)
  }
  return { project, location, folderPath }
}

export const routeProjectSetupSource = async (
  services: CodevisorServerServices,
  serverId: string,
  projectId: string,
  response: ServerResponse
): Promise<void> => {
  const { folderPath, project } = await localFolderOrFail(services, serverId, projectId)
  const folder = await services.checkouts.folderSetupSource(
    folderPath,
    await gitEnvironment(services)
  )
  const source: ProjectSetupSource = { projectId: project.id, ...folder }
  writeJson(response, 200, source)
}

export const routeReadProjectEnvFiles = async (
  services: CodevisorServerServices,
  serverId: string,
  projectId: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  const payload = await readSchema(request, ReadProjectEnvFilesRequestSchema)
  const { folderPath } = await localFolderOrFail(services, serverId, projectId)
  const files = await services.checkouts
    .readEnvFiles(folderPath, payload.paths, await gitEnvironment(services))
    .catch(asBadRequest)
  writeJson(response, 200, { files })
}

export const asBadRequest = (cause: unknown): never => {
  if (cause instanceof EnvFileError) throw new HttpFailure(400, cause.message)
  throw cause
}
