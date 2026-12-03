import type { Workspace, WorkspaceSize } from "@codevisor/api"

import { existingDirectoryIn, matchRouteParams, writeJson } from "../server-context.js"
import type { RouteContext } from "./route-context.js"
import { routeParam } from "./route-params.js"
import { findWorkspace, requireWorkspace } from "./workspace-lookups.js"

export const routeWorkspaceSize = (route: RouteContext): Promise<boolean> | undefined => {
  if (route.request.method !== "GET") return undefined
  const params = matchRouteParams(route.url.pathname, "/v1/workspaces/:workspaceId/size")
  if (params === undefined) return undefined
  return readWorkspaceSize(route, routeParam(params, "workspaceId"))
}

const readWorkspaceSize = async (
  { services, response }: RouteContext,
  workspaceId: string
): Promise<boolean> => {
  const workspace = requireWorkspace(await findWorkspace(services, workspaceId), workspaceId)
  writeJson(response, 200, await workspaceSize(services, workspace))
  return true
}

const workspaceSize = async (
  services: RouteContext["services"],
  workspace: Workspace
): Promise<WorkspaceSize> => {
  if (workspace.isArchived) return {}
  const directory = await existingDirectoryIn(services.checkouts, workspace.rootDirectory ?? null)
  if (directory === undefined) return {}

  const bytes = await services.checkouts.directorySize(directory)
  if (bytes === undefined) return {}
  return { bytes }
}
