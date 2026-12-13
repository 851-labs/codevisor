import type { ServerResponse } from "node:http"

import type { GitHead, Workspace, WorkspaceGit } from "@codevisor/api"
import {
  UpdateWorkspaceRequest as UpdateWorkspaceRequestSchema,
  UpsertWorkspaceRequest as UpsertWorkspaceRequestSchema
} from "@codevisor/api"
import { cachedPullRequest } from "@codevisor/machine-routes"
import {
  archiveForRemoval,
  checkBodyId,
  patchWorkspace,
  putWorkspace,
  removeArchivedWorkspace
} from "@codevisor/navigation-store"
import type { CheckoutService } from "@codevisor/worktrees"

import {
  applyWorkspaceArchiveEffects,
  captureWorkspaceRuntime,
  enqueueWorkspaceArchive,
  matchRoute,
  matchRouteParams,
  readSchema,
  run,
  workspaceGitCheckout,
  writeJson
} from "../server-context.js"
import type { CodevisorServerServices, WorkspaceGitCheckout } from "../server-context.js"
import { assertNotOwnedByBot } from "./bot-guards.js"
import { matchesLabelFilters } from "./label-filters.js"
import { applyNavigation } from "./navigation-changes.js"
import { rejectSyncThrows } from "./route-context.js"
import type { RouteContext } from "./route-context.js"
import { routeParam } from "./route-params.js"
import { restoreSandboxWhenUnarchived } from "./sandbox-restore.js"
import { routeWorkspaceArchive } from "./workspace-archive.js"
import { routeWorkspaceCreate } from "./workspace-create.js"
import { routeWorkspaceFiles } from "./workspace-files.js"
import { findWorkspace, requireWorkspace } from "./workspace-lookups.js"
import { routeWorkspaceMedia } from "./workspace-media.js"
import { routeWorkspacePanes } from "./workspace-panes.js"
import { routeWorkspaceSize } from "./workspace-size.js"

export const routeWorkspaces = (route: RouteContext): Promise<boolean> =>
  rejectSyncThrows(() => dispatchWorkspaceRoute(route))

const dispatchWorkspaceRoute = (route: RouteContext): Promise<boolean> => {
  const { request, url } = route
  if (request.method === "GET" && url.pathname === "/v1/workspaces") return listWorkspaces(route)
  return routeAfterDelegates(route)
}

const routeAfterDelegates = async (route: RouteContext): Promise<boolean> => {
  const { services, fanout, request, response, url, config } = route
  if (await routeWorkspaceCreate(services, fanout, config, request, response, url)) {
    return true
  }

  if (
    await routeWorkspaceMedia(
      services,
      (workspaceId) => findWorkspace(services, workspaceId),
      request,
      response,
      url
    )
  ) {
    return true
  }

  if (
    await routeWorkspaceFiles(
      services,
      config.id,
      (workspaceId) => findWorkspace(services, workspaceId),
      request,
      response,
      url
    )
  ) {
    return true
  }

  return (
    routeWorkspaceReads(route) ??
    routeWorkspaceSize(route) ??
    routeWorkspaceArchive(route) ??
    routeWorkspacePanes(route) ??
    routeWorkspace(route) ??
    false
  )
}

const routeWorkspaceReads = (route: RouteContext): Promise<boolean> | undefined => {
  const { request, url } = route
  const gitRoute = matchRouteParams(url.pathname, "/v1/workspaces/:workspaceId/git")
  if (gitRoute !== undefined && request.method === "GET") return readWorkspaceGit(route, gitRoute)

  if (request.method === "GET" && url.pathname === "/v1/workspace-snapshot")
    return readWorkspaceSnapshot(route)
  return undefined
}

const routeWorkspace = (route: RouteContext): Promise<boolean> | undefined => {
  const { request, url } = route
  const workspaceId = matchRoute(url.pathname, "/v1/workspaces/:id")
  if (workspaceId !== undefined && request.method === "PUT")
    return upsertWorkspace(route, workspaceId)
  if (workspaceId !== undefined && request.method === "PATCH")
    return updateWorkspace(route, workspaceId)
  if (workspaceId !== undefined && request.method === "DELETE")
    return deleteWorkspace(route, workspaceId)
  return undefined
}

const listWorkspaces = async ({ services, response, url }: RouteContext): Promise<boolean> => {
  const workspaces = await run(services.db.listWorkspaces)
  writeJson(
    response,
    200,
    workspaces.filter((workspace) => matchesLabelFilters(workspace.labels, url))
  )
  return true
}

const readWorkspaceGit = async (
  { services, response, url, config }: RouteContext,
  params: Readonly<Record<string, string>>
): Promise<boolean> => {
  const workspaceId = routeParam(params, "workspaceId")
  const workspace = requireWorkspace(await findWorkspace(services, workspaceId), workspaceId)
  const includePullRequest = url.searchParams.get("pullRequest") === "true"
  writeJson(response, 200, await workspaceGit(services, config.id, workspace, includePullRequest))
  return true
}

const readWorkspaceSnapshot = async ({ services, response }: RouteContext): Promise<boolean> => {
  writeJson(response, 200, await run(services.db.getWorkspaceSnapshot))
  return true
}

const upsertWorkspace = async (route: RouteContext, workspaceId: string): Promise<boolean> => {
  const { services, fanout, request, response } = route
  const payload = await readSchema(request, UpsertWorkspaceRequestSchema)
  checkBodyId("Workspace", payload, workspaceId)
  if (payload.isArchived === true) await refuseBotArchive(services, workspaceId)

  const { workspace, wasArchived } = await applyNavigation(services, fanout, (navigation) =>
    putWorkspace(navigation, workspaceId, payload)
  )
  const settled = await applyArchiveEffects(route, workspace, wasArchived)
  restoreSandboxWhenUnarchived(route, settled, wasArchived)
  writeJson(response, 200, settled)
  return true
}

const updateWorkspace = async (route: RouteContext, workspaceId: string): Promise<boolean> => {
  const { services, fanout, request, response } = route
  const payload = await readSchema(request, UpdateWorkspaceRequestSchema)
  requireWorkspace(await findWorkspace(services, workspaceId), workspaceId)
  if (payload.isArchived === true) await refuseBotArchive(services, workspaceId)

  const { workspace, wasArchived } = await applyNavigation(services, fanout, (navigation) =>
    patchWorkspace(navigation, workspaceId, payload)
  )
  const settled = await applyArchiveEffects(route, workspace, wasArchived)
  restoreSandboxWhenUnarchived(route, settled, wasArchived)
  writeJson(response, 200, settled)
  return true
}

const deleteWorkspace = async (route: RouteContext, workspaceId: string): Promise<boolean> => {
  const { services, fanout, routeState, response, config } = route
  await refuseBotDelete(services, workspaceId)
  const workspace = await applyNavigation(services, fanout, (navigation) =>
    archiveForRemoval(navigation, workspaceId)
  )
  if (workspace === undefined) return noContent(response)

  const runtime = await captureWorkspaceRuntime(services, routeState, workspace)
  await applyNavigation(services, fanout, (navigation) =>
    removeArchivedWorkspace(navigation, workspaceId)
  )
  void enqueueWorkspaceArchive(services, fanout, config, workspace, runtime)
  return noContent(response)
}

const workspaceGit = async (
  services: CodevisorServerServices,
  serverId: string,
  workspace: Workspace,
  includePullRequest: boolean
): Promise<WorkspaceGit> => {
  const checkout = await workspaceGitCheckout(services, serverId, workspace)
  if (checkout === undefined) {
    return includePullRequest ? { branch: null, pullRequest: null } : { branch: null }
  }

  const env = await gitEnvironment(services, checkout)
  const head = await checkoutHead(services.checkouts, checkout, env)
  const branch = head.branch
  if (!includePullRequest) return head
  if (branch === null) return { ...head, pullRequest: null }

  const owned = checkout.ownedBranch
  return {
    ...head,
    pullRequest: await cachedPullRequest(services.checkouts, checkout.directory, env, {
      branch,
      owned
    })
  }
}

const gitEnvironment = (
  services: CodevisorServerServices,
  checkout: WorkspaceGitCheckout
): Promise<NodeJS.ProcessEnv> => services.checkouts.gitEnvironment(checkout.directory)

const checkoutHead = (
  checkouts: CheckoutService,
  checkout: WorkspaceGitCheckout,
  env: NodeJS.ProcessEnv
): Promise<GitHead> => {
  if (checkout.branch === undefined) return checkouts.gitHead(checkout.directory, env)
  return Promise.resolve({ branch: checkout.branch })
}

const refuseBotDelete = (services: CodevisorServerServices, workspaceId: string): Promise<void> =>
  assertNotOwnedByBot(services, { workspaceId }, "delete this workspace")

const refuseBotArchive = (services: CodevisorServerServices, workspaceId: string): Promise<void> =>
  assertNotOwnedByBot(services, { workspaceId }, "archive this workspace")

const applyArchiveEffects = (
  { services, fanout, config, routeState }: RouteContext,
  workspace: Workspace,
  wasArchived: boolean
): Promise<Workspace> =>
  applyWorkspaceArchiveEffects(services, fanout, config, routeState, workspace, wasArchived)

const noContent = (response: ServerResponse): boolean => {
  writeJson(response, 204, undefined)
  return true
}
