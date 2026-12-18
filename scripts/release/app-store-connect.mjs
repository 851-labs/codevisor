import { sign } from "node:crypto"
import { setTimeout } from "node:timers/promises"

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")

export function appStoreToken({ privateKey, keyId, issuerId }, now = Date.now()) {
  const issued = Math.floor(now / 1000)
  const header = encode({ alg: "ES256", kid: keyId, typ: "JWT" })
  const payload = encode({
    iss: issuerId,
    iat: issued,
    exp: issued + 1200,
    aud: "appstoreconnect-v1"
  })
  const message = `${header}.${payload}`
  const signature = sign("sha256", Buffer.from(message), {
    key: privateKey,
    dsaEncoding: "ieee-p1363"
  }).toString("base64url")
  return `${message}.${signature}`
}

export class AppStoreConnectError extends Error {
  constructor(method, path, status, details) {
    super(`App Store Connect ${method} ${path} failed (${status}): ${details}`)
    this.name = "AppStoreConnectError"
    this.method = method
    this.path = path
    this.status = status
    this.details = details
    this.errors = []
    try {
      const errors = JSON.parse(details)?.errors
      if (Array.isArray(errors)) this.errors = errors
    } catch {}
  }

  get summary() {
    const codes = this.errors
      .map((error) => error?.code)
      .filter((code) => /^[A-Z_][A-Z0-9_.]*$/.test(code))
    return `App Store Connect ${this.method} ${this.path} failed (${this.status}) ${codes.join(", ")}`.trim()
  }
}

const attemptTimeout = 60_000
const defaultRequestBudget = 2 * 60_000
const readRetryDelays = [5_000, 15_000, 30_000, 60_000]

export function appStoreClient(
  credentials,
  { fetchImplementation = fetch, now = Date.now, sleep = setTimeout } = {}
) {
  return async (
    path,
    { query = {}, method = "GET", body, timeout = defaultRequestBudget } = {}
  ) => {
    const deadline = now() + timeout
    const send = () =>
      fetchImplementation(appStoreUrl(path, query), {
        method,
        headers: {
          Authorization: `Bearer ${appStoreToken(credentials, now())}`,
          "Content-Type": "application/json"
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(Math.min(attemptTimeout, deadline - now()))
      })

    for (const delay of readRetryDelays) {
      const outcome = await sendOnce(send)
      if (!canRetry(method, outcome, now() + delay, deadline)) return settle(outcome, method, path)

      await discard(outcome)
      await sleep(delay)
    }
    return settle(await sendOnce(send), method, path)
  }
}

function appStoreUrl(path, query) {
  const url = new URL(`https://api.appstoreconnect.apple.com/v1/${path}`)
  url.search = new URLSearchParams(query).toString()
  return url
}

async function sendOnce(send) {
  try {
    const response = await send()
    return { response, transient: transientStatus(response.status) }
  } catch (error) {
    return { error, transient: true }
  }
}

const transientStatus = (status) => status === 429 || status >= 500

const canRetry = (method, outcome, resumeAt, deadline) =>
  method === "GET" && outcome.transient && resumeAt < deadline

async function discard({ response }) {
  await response?.body?.cancel()
}

async function settle({ response, error }, method, path) {
  if (error) throw error
  if (!response.ok) {
    const details = await response.text()
    throw new AppStoreConnectError(method, path, response.status, details)
  }
  return response.status === 204 ? undefined : response.json()
}

export async function findApp(client, bundleId) {
  const { data } = await client("apps", { query: { "filter[bundleId]": bundleId } })
  if (data.length !== 1) {
    throw new Error(
      `Expected one accessible App Store Connect app for ${bundleId}; found ${data.length}. Check the API key's team and app access.`
    )
  }
  return data[0]
}

export async function findBuild(client, { appId, version, buildNumber }) {
  const { data, included } = await client("builds", {
    query: {
      "filter[app]": appId,
      "filter[version]": buildNumber,
      "filter[preReleaseVersion.version]": version,
      "filter[preReleaseVersion.platform]": "IOS",
      include: "buildBetaDetail"
    }
  })
  if (!Array.isArray(data)) throw new Error("Expected an App Store Connect build list.")
  if (data.length > 1) throw new Error("Multiple builds matched the iOS version and build number.")
  if (!data.length) return undefined
  const candidate = data[0]
  if (!candidate?.attributes) throw new Error("Missing App Store Connect build attributes.")
  const detail = candidate.relationships?.buildBetaDetail?.data
  return {
    ...candidate,
    betaDetail: included?.find(
      (resource) => resource.type === detail?.type && resource.id === detail?.id
    )
  }
}

export async function waitForBuild(
  client,
  build,
  {
    readinessTimeout = 45 * 60_000,
    interval = 15_000,
    sleep = setTimeout,
    now = () => performance.now(),
    onProgress,
    buildId
  } = {}
) {
  const deadline = now() + readinessTimeout
  const label = `iOS ${build.version} (${build.buildNumber})`
  let lastState = "build not found"
  const timedOut = (cause) =>
    new Error(
      `Timed out waiting for ${label} TestFlight readiness (${lastState}). Rerun the delivery job to resume.`,
      { cause }
    )
  const request = clientUntil(client, deadline, now, timedOut, defaultRequestBudget)

  while (now() < deadline) {
    const candidate = await findInternalBuild(request, build, buildId)
    buildId ??= candidate?.id
    const state = candidate?.attributes.processingState

    const { detail, source } = await internalBetaDetail(request, candidate)
    const internal = detail?.attributes?.internalBuildState
    const status = `processing=${state ?? "not found"}, internal=${internal ?? "not available"}, build=${buildId ?? "unknown"}, ${source}`
    if (status !== lastState) onProgress?.(`${label} TestFlight: ${status}`)
    lastState = status
    if (state === "VALID") {
      assertInternalTestingUsable(internal, build)
      if (["READY_FOR_BETA_TESTING", "IN_BETA_TESTING"].includes(internal))
        return { ...candidate, betaDetail: detail }
    }
    const remaining = deadline - now()
    if (remaining > 0) await sleep(Math.min(interval, remaining))
  }
  throw timedOut()
}

async function findInternalBuild(client, build, buildId) {
  const candidate = await findBuild(client, build)
  if (!candidate) return undefined
  if (candidate.type !== "builds" || !candidate.id || (buildId && candidate.id !== buildId))
    throw new Error(
      `Unexpected TestFlight build ID for iOS ${build.version} (${build.buildNumber}).`
    )

  const app = candidate.relationships?.app?.data
  const number = candidate.attributes?.version
  if ((app && app.id !== build.appId) || (number !== undefined && number !== build.buildNumber))
    throw new Error("App Store Connect returned a different app or build number.")
  assertProcessingAccepted(candidate.attributes.processingState, build)
  if (candidate.betaDetail) assertMatchingDetail(candidate, candidate.betaDetail)
  return candidate
}

async function internalBetaDetail(client, candidate) {
  if (candidate?.attributes.processingState !== "VALID") return { source: "awaiting processing" }
  assertAppStoreEligible(candidate)
  if (candidate.betaDetail?.attributes?.internalBuildState)
    return { detail: candidate.betaDetail, source: "included" }

  return directBetaDetail(client, candidate)
}

async function directBetaDetail(client, candidate) {
  const link = candidate.relationships?.buildBetaDetail?.data
  const included = candidate.betaDetail ? "state missing" : "no matching detail"
  const source = `detail=${link?.id ?? "no linkage"}, included=${included}`
  const path = `builds/${encodeURIComponent(candidate.id)}/buildBetaDetail`
  let detail
  try {
    const response = await client(path)
    detail = response?.data
  } catch (error) {
    if (
      error instanceof AppStoreConnectError &&
      error.method === "GET" &&
      error.path === path &&
      error.status === 404
    )
      return { source: `${source}, direct=404` }
    throw error
  }
  if (detail == null) return { source: `${source}, direct=missing` }

  assertMatchingDetail(candidate, detail)
  const status = detail.attributes?.internalBuildState ? detail.id : "state missing"
  return { detail, source: `${source}, direct=${status}` }
}

function assertMatchingDetail(candidate, detail) {
  const link = candidate.relationships?.buildBetaDetail?.data
  const related = detail.relationships?.build?.data
  if (
    detail.type !== "buildBetaDetails" ||
    !detail.id ||
    (link?.id && link.id !== detail.id) ||
    (related && (related.type !== "builds" || related.id !== candidate.id))
  )
    throw new Error(`Unexpected beta detail for TestFlight build ${candidate.id}.`)
}

function clientUntil(client, deadline, now, timedOut, budget = Infinity) {
  return async (path, options) => {
    const remaining = deadline - now()
    if (remaining <= 0) throw timedOut()
    let result
    try {
      result = await client(path, { ...options, timeout: Math.min(budget, Math.ceil(remaining)) })
    } catch (error) {
      if (now() >= deadline) throw timedOut(error)
      throw error
    }
    if (now() >= deadline) throw timedOut()
    return result
  }
}

function assertProcessingAccepted(state, build) {
  if (state === "FAILED" || state === "INVALID") {
    throw new Error(
      `Apple rejected iOS ${build.version} (${build.buildNumber}): ${state}. See TestFlight build details.`
    )
  }
}

function assertAppStoreEligible(candidate) {
  if (candidate.attributes.expired) throw new Error("The matching TestFlight build has expired.")
  if (candidate.attributes.buildAudienceType !== "APP_STORE_ELIGIBLE") {
    throw new Error("Expected an APP_STORE_ELIGIBLE build for later release promotion.")
  }
}

function assertInternalTestingUsable(internalState, build) {
  if (["PROCESSING_EXCEPTION", "EXPIRED", "MISSING_EXPORT_COMPLIANCE"].includes(internalState)) {
    throw new Error(
      `iOS ${build.version} (${build.buildNumber}) cannot enter internal testing: ${internalState}. See TestFlight build details.`
    )
  }
}

export async function internalGroup(client, appId, { name = "Alpha", id } = {}) {
  if (id) return configuredInternalGroup(client, appId, id)

  const named = await groupsNamed(client, appId, name)
  const internal = named.filter((group) => group.attributes.isInternalGroup)
  if (internal.length > 1) throw new Error(ambiguousGroupMessage(name, internal))
  if (internal.length === 1) return internal[0]
  if (named.length > 0) {
    throw new Error(`TestFlight group ${name} is external; an internal group is required.`)
  }

  return createInternalGroup(client, appId, name)
}

async function configuredInternalGroup(client, appId, id) {
  const { data } = await client("betaGroups", {
    query: { "filter[app]": appId, "filter[id]": id }
  })
  const group = data.find((candidate) => candidate.id === id)
  if (!group) throw new Error(`TestFlight group ${id} does not exist in this app.`)
  if (!group.attributes.isInternalGroup) {
    throw new Error(`TestFlight group ${id} is external; an internal group is required.`)
  }
  return group
}

async function groupsNamed(client, appId, name) {
  const { data } = await client("betaGroups", {
    query: { "filter[app]": appId, "filter[name]": name, limit: String(maxGroupsPerPage) }
  })
  return data.filter((group) => group.attributes.name === name)
}

const maxGroupsPerPage = 200

const ambiguousGroupMessage = (name, groups) =>
  `Multiple internal TestFlight groups are named ${name}: ${groups.map((group) => group.id).join(", ")}. ` +
  "Set the IOS_TESTFLIGHT_INTERNAL_GROUP_ID repository variable to the intended group's ID."

async function createInternalGroup(client, appId, name) {
  const created = await client("betaGroups", {
    method: "POST",
    body: {
      data: {
        type: "betaGroups",
        attributes: {
          name,
          isInternalGroup: true,
          hasAccessToAllBuilds: false,
          publicLinkEnabled: false
        },
        relationships: { app: { data: { type: "apps", id: appId } } }
      }
    }
  })
  return created.data
}

function assertRetryableAssignmentError(error, path, build) {
  if (
    !(error instanceof AppStoreConnectError) ||
    error.status !== 404 ||
    error.method !== "POST" ||
    error.path !== path ||
    error.errors.length === 0 ||
    !error.errors.every(
      (detail) =>
        detail?.code === "NOT_FOUND" &&
        detail.detail === `There is no resource of type 'builds' with id '${build.id}'`
    )
  ) {
    throw error
  }
}

export async function assignBuildToGroup(
  client,
  build,
  group,
  {
    assignmentTimeout = 5 * 60_000,
    interval = 15_000,
    maxInterval = 60_000,
    sleep = setTimeout,
    now = () => performance.now()
  } = {}
) {
  const deadline = now() + assignmentTimeout
  const path = `betaGroups/${group.id}/relationships/builds`
  let lastError
  let accepted = false
  let delay = interval
  const timedOut = (cause = lastError) =>
    new Error(
      `Timed out assigning TestFlight build ${build.id} to ${group.attributes.name} (${group.id}); ` +
        `${accepted ? "assignment accepted, membership not visible" : "assignment not confirmed"}. ` +
        `Rerun the delivery job to resume.${cause ? ` Last error: ${cause.summary ?? cause.message}` : ""}`,
      { cause }
    )
  const request = clientUntil(client, deadline, now, timedOut)
  const isAssigned = async () => {
    const { data } = await request("builds", {
      query: { "filter[id]": build.id, "filter[betaGroups]": group.id, limit: "1" }
    })
    return data.some((candidate) => candidate.type === "builds" && candidate.id === build.id)
  }

  while (now() < deadline) {
    if (await isAssigned()) return
    if (!accepted) {
      try {
        await request(path, {
          method: "POST",
          body: { data: [{ type: "builds", id: build.id }] }
        })
        accepted = true
      } catch (error) {
        assertRetryableAssignmentError(error, path, build)
        lastError = error
      }
      if (accepted && (await isAssigned())) return
    }
    const remaining = deadline - now()
    if (remaining <= 0) break
    await sleep(Math.min(delay, remaining))
    delay = Math.min(delay * 2, maxInterval)
  }
  throw timedOut()
}

export async function deliverInternalBuild(client, build, upload, options = {}) {
  const existing = await findInternalBuild(client, build)
  if (!existing && upload) await upload()
  const processed = await waitForBuild(client, build, { ...options, buildId: existing?.id })
  const group = await internalGroup(client, build.appId, {
    name: options.groupName,
    id: options.groupId
  })
  if (!group?.id || group.attributes?.isInternalGroup !== true)
    throw new Error("Expected a confirmed internal TestFlight group before assignment.")
  await assignBuildToGroup(client, processed, group, options)
  return { build: processed, group }
}
