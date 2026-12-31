import type { IncomingMessage, ServerResponse } from "node:http"

import { routeFs } from "@codevisor/machine-routes"

import { isBrowserProxyRequest } from "./infra/browser-forward-proxy.js"
import { machineRouteServices } from "./machine-route-services.js"
import { routeAgents } from "./routes/agents.js"
import { routeAutoResume } from "./routes/auto-resume-routes.js"
import { refuseAgentVerbOnBot } from "./routes/bot-guards.js"
import { routeBotMascots } from "./routes/bot-mascots.js"
import { routeBotThreads } from "./routes/bot-threads.js"
import { routeBots } from "./routes/bots.js"
import { routeBrowserState } from "./routes/browser-state.js"
import { routeBrowserUse } from "./routes/browser-use.js"
import { routeClientControl } from "./routes/client-control.js"
import { routeCloud } from "./routes/cloud.js"
import { routeDesktop } from "./routes/desktop.js"
import { routeExec } from "./routes/exec.js"
import { routeFeatureFlags } from "./routes/feature-flags.js"
import { routeFeed } from "./routes/feed.js"
import { routeFiles } from "./routes/files.js"
import { routeFirstRun } from "./routes/first-run.js"
import { routeGatewayInvoke } from "./routes/gateway-invoke.js"
import { routeGitAuth } from "./routes/git-auth.js"
import { routeHarnesses } from "./routes/harnesses.js"
import { routeIOSDistribution } from "./routes/ios-distribution.js"
import { routeLinkPreviews } from "./routes/link-previews.js"
import { routeMachineStats } from "./routes/machine-stats.js"
import { routeMcpGateways } from "./routes/mcp-gateways.js"
import { routeMachineMcps } from "./routes/mcp-machine.js"
import { routeMcps, routeMcpScopes, routeNativeMcps } from "./routes/mcps.js"
import { routeNetDirect } from "./routes/net-direct.js"
import { routePluginAccounts } from "./routes/plugin-account-routes.js"
import { pluginAppRouteFor, routePluginApps } from "./routes/plugin-app-routes.js"
import { routePluginCatalog } from "./routes/plugin-catalog-routes.js"
import { routePluginDiscovery } from "./routes/plugin-discovery-routes.js"
import { routePluginEvents } from "./routes/plugin-event-routes.js"
import { routeProjects } from "./routes/projects.js"
import { accountGatewayRouteFor, mcpOAuthRouteFor, publicRouteFor } from "./routes/public-routes.js"
import { routeRoles } from "./routes/roles.js"
import type { RouteContext, RouteFamily } from "./routes/route-context.js"
import { bindSandboxEvents, routeSandboxes } from "./routes/sandboxes.js"
import { routeScreenSharing } from "./routes/screen-sharing.js"
import { firstAuthorizedRouteFor, serverEndpointFor } from "./routes/server-endpoints.js"
import { routeSessionEvents } from "./routes/session-event-routes.js"
import { routeSessions } from "./routes/sessions.js"
import { routeSimulators } from "./routes/simulators.js"
import { routeSkills } from "./routes/skills.js"
import { routeStorage } from "./routes/storage.js"
import { configMutationNamespace, runBackgroundSyncReconcile } from "./routes/sync-reconcilers.js"
import { routeSync } from "./routes/sync.js"
import { routeTerminals } from "./routes/terminals.js"
import { routeToolIcons } from "./routes/tool-icons.js"
import { routeTranscriptStress } from "./routes/transcript-stress.js"
import { routeVoice } from "./routes/voice.js"
import { routeWorkspaceExecTasks } from "./routes/workspace-exec-tasks.js"
import { routeWorkspaceMirrors } from "./routes/workspace-mirrors.js"
import { routeWorkspaces } from "./routes/workspaces.js"
import { authorize, HttpFailure, parseRequestUrl, writeFailure } from "./server-context.js"
import type {
  CodevisorServerConfig,
  CodevisorServerServices,
  EventFanout,
  RouteState
} from "./server-context.js"

export const handleRequest = async (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  fanout: EventFanout,
  routeState: RouteState,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  try {
    if (isBrowserProxyRequest(request)) return routeState.browserProxy.handleHTTP(request, response)

    const url = parseRequestUrl(request)
    const route: RouteContext = { services, fanout, routeState, request, response, url, config }
    bindSandboxEvents(route)
    const gatewayRoute = accountGatewayRouteFor(route)
    if (gatewayRoute !== undefined) return gatewayRoute(route)

    reconcileAfterConfigMutation(route)
    const publicRoute = publicRouteFor(route)
    if (publicRoute !== undefined) return publicRoute(route)

    const oauthRoute = mcpOAuthRouteFor(route)
    if (oauthRoute !== undefined) return await oauthRoute(route)

    const pluginAppRoute = pluginAppRouteFor(route)
    if (pluginAppRoute !== undefined) return pluginAppRoute(route)

    const firstAuthorizedRoute = firstAuthorizedRouteFor(route)
    await authorize(services.db, config, request)
    if (await services.cloudSessions?.request(request, response, url)) return
    if (firstAuthorizedRoute !== undefined) return firstAuthorizedRoute(route)
    await refuseAgentVerbOnBot(services, request, url)

    for (const routeFamily of featureRouteFamilies) {
      if (await routeFamily(route)) return
    }

    const endpoint = serverEndpointFor(route)
    if (endpoint !== undefined) return endpoint(route)

    for (const routeFamily of resourceRouteFamilies) {
      if (await routeFamily(route)) return
    }

    if (routeNetDirect(config, request, response, url)) return
    if (await routeTerminals(services, request, response, url)) return

    throw new HttpFailure(404, "Route not found")
  } catch (cause) {
    writeFailure(response, cause)
  }
}

const featureRouteFamilies: ReadonlyArray<RouteFamily> = [
  ({ services, fanout, routeState, request, response, url }) =>
    routeTranscriptStress(services, fanout, routeState, request, response, url),
  ({ services, config, request, response, url }) =>
    routeScreenSharing(services, config, request, response, url),
  ({ config, request, response, url }) => routeSimulators(config, request, response, url),
  ({ services, request, response, url }) => routeBrowserState(services, request, response, url)
]

const resourceRouteFamilies: ReadonlyArray<RouteFamily> = [
  routeGatewayInvoke,
  routeSandboxes,
  routeStorage,
  routeExec,
  routeWorkspaceMirrors,
  routeWorkspaceExecTasks,
  ({ services, config, fanout, request, response, url }) =>
    routeProjects(services, config, fanout, request, response, url),
  ({ services, request, response, url }) => routeGitAuth(services, request, response, url),
  ({ services, routeState, config, request, response, url }) =>
    routeClientControl(routeState.clientControl, services, config, request, response, url),
  routeWorkspaces,
  routeBotThreads,
  ({ services, config, fanout, routeState, request, response, url }) =>
    routeBots(services, config, fanout, routeState, request, response, url),
  ({ services, request, response, url }) => routeBotMascots(services, request, response, url),
  routeHarnesses,
  ({ services, request, response, url }) => routeBrowserUse(services, request, response, url),
  ({ services, config, fanout, request, response, url }) =>
    routeMachineMcps(services, config, fanout, request, response, url),
  ({ services, request, response, url }) => routeToolIcons(services, request, response, url),
  ({ services, request, response, url }) => routeLinkPreviews(services, request, response, url),
  ({ services, request, response, url }) => routeMachineStats(services, request, response, url),
  ({ services, config, request, response, url }) =>
    routeRoles(services, config, request, response, url),
  routeFirstRun,
  routeMcpGateways,
  ({ services, routeState, request, response, url }) =>
    routeMcps(services, request, response, url, routeState),
  ({ services, request, response, url }) => routePluginCatalog(services, request, response, url),
  routePluginApps,
  ({ services, request, response, url }) => routeMcpScopes(services, request, response, url),
  ({ services, request, response, url }) => routeNativeMcps(services, request, response, url),
  ({ services, request, response, url }) => routeSkills(services, request, response, url),
  routeSync,
  routeFeatureFlags,
  routeFeed,
  routeIOSDistribution,
  routeVoice,
  routeDesktop,
  ({ services, request, response, url }) => routeSessionEvents(services, request, response, url),
  ({ routeState, request, response, url }) => routeAutoResume(routeState, request, response, url),
  routeAgents,
  routePluginEvents,
  routePluginAccounts,
  routePluginDiscovery,
  routeSessions,
  ({ services, request, response, url }) => routeFiles(services, request, response, url),
  ({ services, request, response, url }) =>
    routeFs(machineRouteServices(services), request, response, url),
  ({ config, request, response, url }) => routeCloud(config, request, response, url)
]

const reconcileAfterConfigMutation = ({
  services,
  config,
  fanout,
  request,
  response,
  url
}: RouteContext): void => {
  const mutatedPlane = configMutationNamespace(request.method, url.pathname)
  if (mutatedPlane === undefined) return

  response.once("finish", () => {
    if (response.statusCode < 400)
      void runBackgroundSyncReconcile(services, config, fanout, mutatedPlane)
  })
}
