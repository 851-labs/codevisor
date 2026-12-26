import type { IncomingMessage, ServerResponse } from "node:http"

import { SavedProjectWork, type LegacySavedWork, type PushedProjectBranch } from "@codevisor/api"
import type { SavedWork } from "@codevisor/worktrees"

import {
  getProjectOrFail,
  localLocationOrFail,
  readSchema,
  writeJson,
  type CodevisorServerServices
} from "../server-context.js"

export const readPushedBranch = async (
  services: CodevisorServerServices,
  serverId: string,
  projectId: string,
  response: ServerResponse
): Promise<boolean> => {
  const { folderPath, environment } = await projectCheckout(services, serverId, projectId)
  const branch = await services.checkouts.pushedBranch(folderPath, environment)
  const answer: PushedProjectBranch = branch === undefined ? {} : { branch }
  writeJson(response, 200, answer)
  return true
}

export const restoreProjectWork = async (
  services: CodevisorServerServices,
  serverId: string,
  projectId: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  const work = await readSchema(request, SavedProjectWork)
  writeJson(response, 200, {
    restored: await applySavedWork(services, serverId, projectId, work)
  })
  return true
}

export const applySavedWork = async (
  services: CodevisorServerServices,
  serverId: string,
  projectId: string,
  work: SavedProjectWork
): Promise<boolean> => {
  const { folderPath, environment } = await projectCheckout(services, serverId, projectId)
  if (!("bundle" in work))
    return services.checkouts.checkoutPushedBranch(folderPath, work.branch, environment)

  await services.checkouts.restoreSavedWork(folderPath, savedWorkOf(work), environment)
  return true
}

const projectCheckout = async (
  services: CodevisorServerServices,
  serverId: string,
  projectId: string
) => {
  const project = await getProjectOrFail(services.db, projectId)
  const { folderPath } = localLocationOrFail(serverId, project)
  return { folderPath, environment: await services.checkouts.gitEnvironment(folderPath) }
}

const savedWorkOf = (work: LegacySavedWork): SavedWork => ({
  ...(work.branch === undefined ? {} : { branch: work.branch }),
  head: work.head,
  snapshot: work.snapshot,
  bundle: Buffer.from(work.bundle, "base64")
})
