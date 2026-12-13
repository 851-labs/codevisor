import type { IncomingMessage } from "node:http"

import type {
  CreateSessionRequest,
  EventEnvelope,
  SessionSummary,
  WorkspacePane
} from "@codevisor/api"
import {
  PromoteWorkspacePaneToChatRequest as PromoteWorkspacePaneToChatRequestSchema,
  ReorderWorkspacePanesRequest as ReorderWorkspacePanesRequestSchema,
  UpdateWorkspacePaneRequest as UpdateWorkspacePaneRequestSchema,
  UpsertWorkspacePaneRequest as UpsertWorkspacePaneRequestSchema
} from "@codevisor/api"
import {
  checkPanePromotion,
  closePane as closeNavigationPane,
  patchPane,
  promotePane,
  putPane,
  reorderPanes as reorderNavigationPanes
} from "@codevisor/navigation-store"

import {
  appendAndPublish,
  matchRouteParams,
  readSchema,
  run,
  writeJson
} from "../server-context.js"
import { applyNavigation, publishEvents } from "./navigation-changes.js"
import type { RouteContext } from "./route-context.js"
import { routeParam } from "./route-params.js"
import { createSessionIfMissing } from "./session-workspace.js"

type RouteParams = Readonly<Record<string, string>>

interface PaneIds {
  readonly workspaceId: string
  readonly paneId: string
}

interface EnsuredChat {
  readonly session: SessionSummary
  readonly created: boolean
}

export const routeWorkspacePanes = (route: RouteContext): Promise<boolean> | undefined => {
  const { request, url } = route
  if (request.method === "GET" && url.pathname === "/v1/workspace-panes") return listPanes(route)

  const promoteRoute = matchRouteParams(
    url.pathname,
    "/v1/workspaces/:workspaceId/panes/:paneId/promote-chat"
  )
  if (promoteRoute !== undefined && request.method === "POST")
    return promotePaneToChat(route, promoteRoute)

  const reorderRoute = matchRouteParams(url.pathname, "/v1/workspaces/:workspaceId/panes/reorder")
  if (reorderRoute !== undefined && request.method === "POST")
    return reorderPanes(route, reorderRoute)

  const paneRoute = matchRouteParams(url.pathname, "/v1/workspaces/:workspaceId/panes/:paneId")
  const closeRoute = matchRouteParams(
    url.pathname,
    "/v1/workspaces/:workspaceId/panes/:paneId/close"
  )
  const closedPaneRoute = paneToClose(request, closeRoute, paneRoute)
  if (closedPaneRoute !== undefined) return closePane(route, closedPaneRoute)
  if (paneRoute !== undefined && request.method === "PUT") return upsertPane(route, paneRoute)
  if (paneRoute !== undefined && request.method === "PATCH") return updatePane(route, paneRoute)
  return undefined
}

const listPanes = async ({ services, response }: RouteContext): Promise<boolean> => {
  writeJson(response, 200, await run(services.db.listWorkspacePanes))
  return true
}

const promotePaneToChat = async (route: RouteContext, params: RouteParams): Promise<boolean> => {
  const { services, request, response } = route
  const payload = await readSchema(request, PromoteWorkspacePaneToChatRequestSchema)
  const { workspaceId, paneId } = paneIds(params)
  await run(
    services.db.navigate((navigation) =>
      checkPanePromotion(navigation, workspaceId, paneId, payload.session.projectId)
    )
  )

  const { session: ensured, created } = await ensureChat(route, payload.session)
  const promoted = await run(
    services.db.navigate((navigation) =>
      promotePane(navigation, workspaceId, paneId, ensured, payload.title)
    )
  )
  const session = await run(services.db.getSessionSummary(ensured.id))
  await appendAndPublish(services.db, route.fanout, chatEventKind(created), session.id, session)
  await publishEvents(route, promoted.events)
  writeJson(response, created ? 201 : 200, { pane: promoted.value, session })
  return true
}

const reorderPanes = async (route: RouteContext, params: RouteParams): Promise<boolean> => {
  const payload = await readSchema(route.request, ReorderWorkspacePanesRequestSchema)
  const workspaceId = routeParam(params, "workspaceId")
  const panes = await navigate(route, (navigation) =>
    reorderNavigationPanes(navigation, workspaceId, payload.paneIds)
  )
  writeJson(route.response, 200, panes)
  return true
}

const closePane = async (route: RouteContext, params: RouteParams): Promise<boolean> => {
  const { workspaceId, paneId } = paneIds(params)
  await navigate(route, (navigation) => closeNavigationPane(navigation, workspaceId, paneId))
  writeJson(route.response, 200, {})
  return true
}

const upsertPane = async (route: RouteContext, params: RouteParams): Promise<boolean> => {
  const payload = await readSchema(route.request, UpsertWorkspacePaneRequestSchema)
  const { workspaceId, paneId } = paneIds(params)
  const pane = await navigate(route, (navigation) =>
    putPane(navigation, workspaceId, paneId, payload)
  )
  writeJson(route.response, 200, pane)
  return true
}

const updatePane = async (route: RouteContext, params: RouteParams): Promise<boolean> => {
  const payload = await readSchema(route.request, UpdateWorkspacePaneRequestSchema)
  const { workspaceId, paneId } = paneIds(params)
  const pane = await navigate(route, (navigation) =>
    patchPane(navigation, workspaceId, paneId, payload)
  )
  writeJson(route.response, 200, pane)
  return true
}

const navigate = <A>(
  { services, fanout }: RouteContext,
  change: Parameters<typeof applyNavigation<A>>[2]
): Promise<A> => applyNavigation(services, fanout, change)

const paneToClose = (
  request: IncomingMessage,
  closeRoute: RouteParams | undefined,
  paneRoute: RouteParams | undefined
): RouteParams | undefined => {
  if (closeRoute !== undefined && request.method === "POST") return closeRoute
  if (paneRoute !== undefined && request.method === "DELETE") return paneRoute
  return undefined
}

const paneIds = (params: RouteParams): PaneIds => ({
  workspaceId: routeParam(params, "workspaceId"),
  paneId: routeParam(params, "paneId")
})

const ensureChat = (route: RouteContext, chat: CreateSessionRequest): Promise<EnsuredChat> =>
  createSessionIfMissing(
    route.services,
    route.fanout,
    route.routeState,
    route.config,
    { ...chat, workspaceId: undefined },
    false
  )

const chatEventKind = (created: boolean): EventEnvelope["kind"] =>
  created ? "session.created" : "session.updated"

export const publishPaneUpdated = (
  { services, fanout }: RouteContext,
  pane: WorkspacePane
): Promise<EventEnvelope> =>
  appendAndPublish(services.db, fanout, "workspace.pane.updated", pane.id, pane)
