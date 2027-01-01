import {
  CreateSandboxRequest,
  decode,
  isCloudHostedSandboxProvider,
  SANDBOX_CONSENT_NEEDED,
  SANDBOX_CONSENT_NEEDED_MESSAGE,
  SaveSandboxAccountRequest,
  SaveSandboxProfileRequest
} from "@codevisor/api"
import type { SandboxReleaseChannel } from "@codevisor/sandboxes"
import { Schema } from "effect"

import { CloudSandboxError, type CloudSandboxClient } from "../infra/cloud-sandbox-client.js"
import { listAccounts, profileAvailability, providerInfos } from "../infra/sandbox-catalog.js"
import { hostCapabilities, hostMaximums } from "../infra/sandbox-catalog.js"
import { HttpFailure, readJson, writeJson } from "../server-context.js"
import { isRecord } from "../unknown-values.js"
import { isRoute, type RouteContext } from "./route-context.js"
import { createSandboxHere } from "./sandbox-creation.js"
import { createAccountHere, createProfileHere } from "./sandbox-settings.js"
import type { CloudSandboxes, SandboxesService } from "./sandboxes.js"

type CloudExchange = Pick<CloudSandboxClient, "exchange">

const BY_ID = /^\/v1\/(sandboxes|sandbox-accounts|sandbox-profiles)\/([^/]+)(\/[a-z]+)?$/
const WITH_BODY = new Set(["POST", "PUT", "PATCH"])

export const routeCloudSandboxes = async (
  route: RouteContext,
  service: SandboxesService
): Promise<boolean> => {
  const cloud = service.cloud
  if (cloud === undefined) return false
  if (await mergedLists(route, service, cloud)) return true
  if (await routedCreation(route, service, cloud)) return true
  return forwardedById(route, service, cloud)
}

const mergedLists = async (
  route: RouteContext,
  service: SandboxesService,
  cloud: CloudSandboxes
): Promise<boolean> => {
  const { url, request, response } = route
  const { catalog } = service
  if (isRoute(url, request, "/v1/sandboxes", "GET")) {
    const here = [...(await service.sandboxes.list()), ...(await cloud.awaitingHandoff())]
    writeJson(response, 200, byId(here, arrayOf(await cloudList(cloud, "/api/sandboxes"))))
    return true
  }
  if (isRoute(url, request, "/v1/sandbox-providers", "GET")) {
    const there = await cloudList(cloud, "/api/sandbox-providers")
    writeJson(response, 200, {
      providers: [...providerInfos(catalog.adapters), ...arrayOf(fieldOf(there, "providers"))],
      capabilities: hostCapabilities(catalog.adapters),
      maximums: hostMaximums(catalog.adapters)
    })
    return true
  }
  const lists: ReadonlyArray<readonly [string, string, () => Promise<ReadonlyArray<unknown>>]> = [
    [
      "/v1/sandbox-accounts",
      "accounts",
      async () => byId(await listAccounts(catalog), await awaitingAccounts(service))
    ],
    ["/v1/sandbox-profiles", "profiles", () => catalog.settings.profiles()],
    ["/v1/sandbox-profiles/availability", "profiles", () => profileAvailability(catalog)]
  ]
  for (const [path, key, here] of lists) {
    if (!isRoute(url, request, path, "GET")) continue
    const there = arrayOf(fieldOf(await cloudList(cloud, path.replace("/v1/", "/api/")), key))
    writeJson(response, 200, { [key]: byId(await here(), there) })
    return true
  }
  return false
}

const routedCreation = async (
  route: RouteContext,
  service: SandboxesService,
  cloud: CloudExchange
): Promise<boolean> => {
  const { url, request } = route
  const { catalog } = service
  if (isRoute(url, request, "/v1/sandboxes", "POST")) {
    const body = await readJson(request)
    const wanted = decodeBody(CreateSandboxRequest, body)
    if (managesHere(await catalog.settings.profile(wanted.profileId)))
      return createSandboxHere(route, service.sandboxes, wanted)
    return forward(route, cloud, "/api/sandboxes", onOwnChannel(body, service.releaseChannel?.()))
  }
  if (isRoute(url, request, "/v1/sandbox-accounts", "POST")) {
    const body = await readJson(request)
    const wanted = decodeBody(SaveSandboxAccountRequest, body)
    if (!isCloudHostedSandboxProvider(wanted.provider))
      return createAccountHere(route, catalog, wanted)
    return forward(route, cloud, "/api/sandbox-accounts", body)
  }
  if (isRoute(url, request, "/v1/sandbox-profiles", "POST")) {
    const body = await readJson(request)
    const wanted = decodeBody(SaveSandboxProfileRequest, body)
    if (!isCloudHostedSandboxProvider(wanted.provider))
      return createProfileHere(route, catalog, wanted)
    return forward(route, cloud, "/api/sandbox-profiles", body)
  }
  return false
}

const onOwnChannel = (body: unknown, releaseChannel: SandboxReleaseChannel | undefined): unknown =>
  releaseChannel === undefined || typeof body !== "object" || body === null
    ? body
    : { releaseChannel, ...body }

const forwardedById = async (
  route: RouteContext,
  service: SandboxesService,
  cloud: CloudSandboxes
): Promise<boolean> => {
  const match = BY_ID.exec(route.url.pathname)
  if (match === null) return false
  const [, collection = "", id = ""] = match
  const wanted = decodeURIComponent(id)
  if (await isHere(service, collection, wanted)) return false
  if (await awaitsHandoff(service, cloud, collection, wanted))
    throw new HttpFailure(409, SANDBOX_CONSENT_NEEDED_MESSAGE, SANDBOX_CONSENT_NEEDED)
  let body: unknown
  if (WITH_BODY.has(route.request.method ?? "")) body = await readJson(route.request)
  const path = `${route.url.pathname.replace("/v1/", "/api/")}${route.url.search}`
  return forward(route, cloud, path, body)
}

const isHere = async (service: SandboxesService, collection: string, id: string) => {
  if (collection === "sandboxes")
    return (await service.sandboxes.list()).some((sandbox) => sandbox.id === id)
  if (collection === "sandbox-accounts")
    return managesHere(await service.catalog.settings.account(id))
  return managesHere(await service.catalog.settings.profile(id))
}

const awaitsHandoff = async (
  service: SandboxesService,
  cloud: CloudSandboxes,
  collection: string,
  id: string
): Promise<boolean> => {
  if (collection === "sandboxes")
    return (await cloud.awaitingHandoff()).some((sandbox) => sandbox.id === id)
  if (collection === "sandbox-accounts")
    return (await service.catalog.settings.account(id)) !== undefined
  return (await service.catalog.settings.profile(id)) !== undefined
}

const awaitingAccounts = async (service: SandboxesService) =>
  (await service.catalog.settings.accounts())
    .filter((account) => isCloudHostedSandboxProvider(account.provider))
    .map(({ values, ...account }) => ({ ...account, values: {}, secretsSet: Object.keys(values) }))

const managesHere = (found: { readonly provider: string } | undefined): boolean =>
  found !== undefined && !isCloudHostedSandboxProvider(found.provider)

const byId = (
  here: ReadonlyArray<unknown>,
  there: ReadonlyArray<unknown>
): ReadonlyArray<unknown> => {
  const seen = new Set(here.map((item) => fieldOf(item, "id")))
  return [...here, ...there.filter((item) => !seen.has(fieldOf(item, "id")))]
}

const forward = async (
  route: RouteContext,
  cloud: CloudExchange,
  path: string,
  body: unknown
): Promise<boolean> => {
  const answer = await cloud.exchange(route.request.method ?? "GET", path, body).catch(failure)
  if (answer.body === undefined) route.response.writeHead(answer.status).end()
  else writeJson(route.response, answer.status, answer.body)
  return true
}

const failure = (cause: unknown): never => {
  if (cause instanceof CloudSandboxError)
    throw new HttpFailure(cause.status, cause.message, cause.code, cause.details)
  throw cause
}

const cloudList = async (cloud: CloudExchange, path: string): Promise<unknown> => {
  try {
    return (await cloud.exchange("GET", path)).body
  } catch (cause) {
    if (cause instanceof HttpFailure) throw cause
    return undefined
  }
}

const fieldOf = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined)

const arrayOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : [])

const decodeBody = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  body: unknown
): S["Type"] => {
  try {
    return decode(schema)(body)
  } catch (cause) {
    throw new HttpFailure(400, cause instanceof Error ? cause.message : String(cause))
  }
}
