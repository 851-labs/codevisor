import {
  ChooseSandboxHarnessRequest,
  ClaimSandboxWorkspaceRequest,
  CreateSandboxRequest,
  DEFAULT_SANDBOX_WAIT_TIMEOUT_MS,
  MAX_SANDBOX_WAIT_TIMEOUT_MS,
  WaitForSandboxRequest
} from "@codevisor/api"
import { FLEET_SANDBOX_CHATS_PATH, type Sandbox } from "@codevisor/api"
import type { SandboxReleaseChannel } from "@codevisor/sandboxes"

import type { CloudSandboxClient } from "../infra/cloud-sandbox-client.js"
import {
  localRequest,
  SandboxArchiveRequest,
  type LocalServer,
  type StoredArchive
} from "../infra/sandbox-archive.js"
import type { SandboxCatalogDeps } from "../infra/sandbox-catalog.js"
import type { SandboxEventPublisher } from "../infra/sandbox-local-workspaces.js"
import { SandboxRestoreRequest, type RestoredPackage } from "../infra/sandbox-package-restore.js"
import type { Sandboxes } from "../infra/sandboxes.js"
import { appendAndPublish, HttpFailure, readSchema, writeJson } from "../server-context.js"
import { isDirectLocalRequest } from "../server-http.js"
import { isRoute, methodRouteId, type RouteContext } from "./route-context.js"
import { receiveSandboxChats } from "./sandbox-chats.js"
import { routeCloudSandboxes } from "./sandbox-cloud.js"
import { createSandboxHere, setupPublisher } from "./sandbox-creation.js"
import { routeSandboxSettings } from "./sandbox-settings.js"

export interface CloudSandboxes extends Pick<CloudSandboxClient, "exchange"> {
  readonly awaitingHandoff: () => Promise<ReadonlyArray<Sandbox>>
  readonly restore: (workspaceId: string, sandboxId: string, workspaceName: string) => Promise<void>
  readonly startAgentWhenReady?: (sandboxId: string) => void
}

export interface SandboxesService {
  readonly checkpoint?: () => void
  readonly workspaceDeleted?: (workspaceId: string) => Promise<void>
  readonly wakeMachine?: (machineId: string) => Promise<void>
  readonly sandboxes: Sandboxes
  readonly storeArchive?: (
    request: SandboxArchiveRequest,
    local: LocalServer
  ) => Promise<StoredArchive>
  readonly restorePackage?: (
    request: SandboxRestoreRequest,
    local: LocalServer
  ) => Promise<RestoredPackage>
  readonly catalog: SandboxCatalogDeps
  readonly cloud?: CloudSandboxes
  readonly releaseChannel?: () => SandboxReleaseChannel | undefined
  readonly bindEvents?: (publish: SandboxEventPublisher) => void
  readonly environmentChanged?: () => void
}

export const routeSandboxes = async (route: RouteContext): Promise<boolean> => {
  if (!route.url.pathname.startsWith("/v1/sandbox")) return false
  const service = route.services.sandboxes
  if (service === undefined) throw new HttpFailure(501, "Sandboxes are unavailable here")

  if (await routeCloudSandboxes(route, service)) return true
  if (await routeSandboxSettings(route, service.catalog)) return true
  if (await routeSandboxArchive(route, service)) return true
  if (await routeSandboxRestore(route, service)) return true
  return dispatchSandboxes(route, service.sandboxes)
}

export const bindSandboxEvents = ({ services, fanout }: RouteContext): void => {
  services.sandboxes?.bindEvents?.((kind, id, payload) =>
    appendAndPublish(services.db, fanout, kind, id, payload)
  )
}

const dispatchSandboxes = async (route: RouteContext, sandboxes: Sandboxes): Promise<boolean> => {
  const { request, response, url } = route
  if (isRoute(url, request, "/v1/sandboxes", "GET")) {
    writeJson(response, 200, await sandboxes.list())
    return true
  }
  if (isRoute(url, request, "/v1/sandboxes", "POST")) {
    return createSandboxHere(route, sandboxes, await readSchema(request, CreateSandboxRequest))
  }
  const destroyId = methodRouteId(route, "DELETE", "/v1/sandboxes/:id")
  if (destroyId !== undefined) {
    await sandboxes.destroy(destroyId)
    writeJson(response, 200, { destroyed: destroyId })
    return true
  }
  if (await readSandbox(route, sandboxes)) return true
  const waitId = methodRouteId(route, "POST", "/v1/sandboxes/:id/wait")
  if (waitId !== undefined) {
    const { timeoutMs } = await readSchema(request, WaitForSandboxRequest)
    writeJson(response, 200, await sandboxes.wait(waitId, waitTimeout(timeoutMs)))
    return true
  }
  const wakeId = methodRouteId(route, "POST", "/v1/sandboxes/:id/wake")
  if (wakeId !== undefined) {
    writeJson(response, 202, await sandboxes.wake(wakeId))
    return true
  }
  const pauseId = methodRouteId(route, "POST", "/v1/sandboxes/:id/pause")
  if (pauseId !== undefined) {
    const machine = await sandboxes.get(pauseId)
    throw new HttpFailure(
      409,
      `${machine.name} runs on one of your Macs, which pauses it on its own after its profile's Pause after time; pausing by hand works for sandboxes Codevisor Cloud runs`
    )
  }
  const retryId = methodRouteId(route, "POST", "/v1/sandboxes/:id/retry")
  if (retryId !== undefined) {
    writeJson(response, 202, await sandboxes.retry(retryId, setupPublisher(route)))
    return true
  }
  if (await chooseHarness(route, sandboxes)) return true
  const claimId = methodRouteId(route, "POST", "/v1/sandboxes/:id/workspace")
  if (claimId === undefined) return false

  const { workspaceId } = await readSchema(request, ClaimSandboxWorkspaceRequest)
  writeJson(response, 200, await sandboxes.claimWorkspace(claimId, workspaceId))
  return true
}

const chooseHarness = async (route: RouteContext, sandboxes: Sandboxes): Promise<boolean> => {
  const id = methodRouteId(route, "PUT", "/v1/sandboxes/:id/harness")
  if (id === undefined) return false

  const { harnessId } = await readSchema(route.request, ChooseSandboxHarnessRequest)
  writeJson(route.response, 200, await sandboxes.chooseHarness(id, harnessId))
  return true
}

const readSandbox = async (route: RouteContext, sandboxes: Sandboxes): Promise<boolean> => {
  const getId = methodRouteId(route, "GET", "/v1/sandboxes/:id")
  if (getId !== undefined) {
    writeJson(route.response, 200, await sandboxes.get(getId))
    return true
  }
  const logId = methodRouteId(route, "GET", "/v1/sandboxes/:id/log")
  if (logId === undefined) return false

  writeJson(route.response, 200, { lines: await sandboxes.log(logId, lastLines(route.url)) })
  return true
}

const waitTimeout = (timeoutMs: number | undefined): number =>
  Math.min(Math.max(timeoutMs ?? DEFAULT_SANDBOX_WAIT_TIMEOUT_MS, 0), MAX_SANDBOX_WAIT_TIMEOUT_MS)

const lastLines = (url: URL): number | undefined => {
  const raw = url.searchParams.get("last")
  if (raw === null || raw === "") return undefined
  const last = Number(raw)
  if (!Number.isSafeInteger(last) || last < 1) {
    throw new HttpFailure(400, "last must be a positive integer")
  }
  return last
}

const routeSandboxArchive = async (
  route: RouteContext,
  service: SandboxesService
): Promise<boolean> => {
  const { request, response, url } = route
  if (!isRoute(url, request, "/v1/sandbox-archive", "POST")) return false
  if (!isDirectLocalRequest(request) || service.storeArchive === undefined) {
    throw new HttpFailure(403, "Only Codevisor Cloud, through this sandbox's provider, can do this")
  }
  const body = await readSchema(request, SandboxArchiveRequest)
  writeJson(response, 200, await service.storeArchive(body, thisServer(route)))
  return true
}

const routeSandboxRestore = async (
  route: RouteContext,
  service: SandboxesService
): Promise<boolean> => {
  const { request, response, url } = route
  if (!isRoute(url, request, "/v1/sandbox-restore", "POST")) return false
  if (!isDirectLocalRequest(request) || service.restorePackage === undefined) {
    throw new HttpFailure(403, "Only Codevisor Cloud, through this sandbox's provider, can do this")
  }
  const body = await readSchema(request, SandboxRestoreRequest)
  writeJson(response, 200, await service.restorePackage(body, thisServer(route)))
  return true
}

const thisServer = (route: RouteContext): LocalServer => {
  const request = localRequest(`http://127.0.0.1:${String(route.request.socket.localPort)}`)
  const self = { machineId: route.config.id, machineName: route.config.name }
  return {
    request,
    invoke: async (tool, args) => {
      if (tool === FLEET_SANDBOX_CHATS_PATH) {
        return receiveSandboxChats(
          route,
          { origin: self, verified: true, fromConnectedAgent: false },
          args
        )
      }
      throw new HttpFailure(400, `Can't restore or package with ${tool}`)
    }
  }
}
