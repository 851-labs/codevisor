import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"

import { harnessPanel } from "./harness-panel.mjs"
import { identifier } from "./question-fields.mjs"
import { validId } from "./records.mjs"
import { PluginAccountIssue } from "./settings-account-steps.mjs"
import { clonePanel } from "./settings-clone.mjs"
import { cloudPanels } from "./settings-cloud.mjs"
import { developerPanel, featureFlagPaths, voiceEnabled } from "./settings-developer.mjs"
import { canSwitchHarness, localProfile } from "./settings-harness-accounts.mjs"
import { harnessFleet } from "./settings-harness-fleet.mjs"
import { networkPreference } from "./settings-network.mjs"
import { catalogReadKind } from "./settings-plugin-catalog.mjs"
import { privacyPanel } from "./settings-privacy.mjs"
import { projectLocations } from "./settings-project-locations.mjs"
import { projectPanels } from "./settings-project-target.mjs"
import { sandboxesPanel } from "./settings-sandboxes.mjs"
import { settingsService } from "./settings-service.mjs"
import { providerStatus, signInWrite } from "./settings-sign-in.mjs"
import { skillsPanel } from "./settings-skills.mjs"
import { storageId, storagePanel } from "./settings-storage.mjs"
import { machineUpdateCenter } from "./settings-update-center.mjs"
import { voicePanel } from "./settings-voice.mjs"
import { read, readJson } from "./worktree-http.mjs"

export function worktreeHarnesses({
  record,
  info,
  signal,
  checkMachine,
  refresh,
  manageHarnesses
}) {
  async function saveHarness(path, body) {
    if (!manageHarnesses || path !== "sync/harnesses") throw new Error("Read-only worktree")
    const response = await fetch("http://127.0.0.1:" + record.port + "/v1/sync/harnesses", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
      redirect: "error"
    })
    if (response.status !== 200) throw new Error("Could not confirm the change")
    return readJson(response, 2 * 1024 * 1024)
  }
  return harnessPanel({
    serverId: info.id,
    verify: checkMachine,
    get: (path) =>
      read(
        record.port,
        path,
        2 * 1024 * 1024,
        AbortSignal.any([signal, AbortSignal.timeout(7000)])
      ),
    put: manageHarnesses ? saveHarness : undefined,
    refresh
  })
}

const reads = [
  "storage",
  "navigation",
  "feature-flags",
  "voice/settings",
  "info",
  "cloud",
  "machines",
  "skills",
  "skills/:skill",
  "mcps",
  "browser-use",
  "mcps/:id/machine-state",
  "plugins/:id/accounts",
  "plugins/events/subscriptions",
  "sandbox-accounts",
  "sandbox-profiles",
  "sandboxes",
  "sync/settings",
  "sync/mcp-overlays",
  "sync/harnesses",
  "sync/harness-readiness",
  "updates/run"
]
const interactiveReads = [
  "fs/list",
  "projects/:id/git/branches",
  "projects/clone-settings",
  "cloud/local-network",
  "plugins/:id/accounts/:guide/guide",
  "mcps/codevisor/tools",
  "mcps/browser/tools",
  "mcps/computer/tools",
  "sandbox-providers",
  "sandbox-profiles/availability",
  "sandbox-accounts/:id/maximums"
]
const managementReads = [
  "restart/drain",
  "harnesses?include=lifecycle",
  "harnesses/codex/bundled-app",
  "harnesses/:harness/accounts",
  "harnesses/pi/providers",
  "harnesses/opencode/accounts/:account/providers"
]

const puts = [
  ...featureFlagPaths,
  "voice/settings",
  "projects/clone-settings",
  "skills/:skill",
  "mcps/:id/machine-state",
  "sandbox-profiles/:id",
  "sandbox-accounts/:id",
  "cloud/direct-paths",
  "sync/settings"
]
const changes = [
  ["PATCH", "projects/:id", 200],
  ["POST", "skills", 201],
  ["POST", "skills/discover-remote", 200],
  ["POST", "skills/import-remote", 201],
  ["DELETE", "skills/:skill", 200],
  ["POST", "sandbox-accounts", 201],
  ["DELETE", "sandbox-accounts/:id", 204],
  ["POST", "sandbox-profiles", 201],
  ["DELETE", "sandbox-profiles/:id", 204],
  ["DELETE", "machines/:machine", 200],
  ["PATCH", "mcps/:id", 200],
  ["DELETE", "mcps/:id", 204],
  ["POST", "mcps/:id/oauth-disconnect", 200],
  ["DELETE", "plugins/:id/accounts/:id", 200],
  ["DELETE", "plugins/events/subscriptions/:id", 200]
]
const managementChanges = [
  ["PATCH", "harnesses/:harness", 200],
  ["POST", "harnesses/rescan", 200],
  ["POST", "harnesses/:multi/accounts/:account/activate", 200],
  ["POST", "harnesses/opencode/accounts", 201],
  ["PATCH", "harnesses/opencode/accounts/:localProfile", 200],
  ["DELETE", "harnesses/opencode/accounts/:localProfile", 204],
  ["POST", "harnesses/check-updates", 200],
  ["POST", "harnesses/:harness/install", 202],
  ["POST", "harnesses/:harness/update", 202],
  ["POST", "harnesses/codex/bundled-app/update", 202],
  ["DELETE", "updates/run", 200],
  ["POST", "updates/run", 202]
]

const requestLimit = 1024 * 1024
const responseLimit = 2 * 1024 * 1024
const confirmationScope = new AsyncLocalStorage()

export async function openSettingsTransport(options) {
  let network
  try {
    network = networkPreference(options)
  } catch {
    return settingsTransport({ ...options, network: { status: () => ({ failed: true }) } })
  }
  if (network) {
    const stop = AbortSignal.any([options.signal, AbortSignal.timeout(3000)])
    const write = settingsWriter({ ...options, network, signal: stop }, false, false)
    await network.restore(write).catch(() => undefined)
  }
  return settingsTransport({ ...options, network })
}

export function settingsTransport(options) {
  const { mode, live, manageHarnesses, checkedRead, info, refresh, signal } = options
  const installed = mode === "interactive"
  const authAvailable = installed && process.platform === "darwin" && info?.platform === "darwin"
  const editable = installed || (mode === undefined && live === true)
  const management = installed || (editable && manageHarnesses === true)
  const allowed = [...reads]
  if (editable) allowed.push(...interactiveReads)
  if (management) allowed.push(...managementReads)

  function get(path) {
    const kind = catalogReadKind(path)
    const catalog =
      kind === "catalog" ||
      (kind === "sign-in" && editable && confirmationScope.getStore() === true)
    if (
      !catalog &&
      !(authAvailable && providerStatus(path)) &&
      !allowed.some((pattern) => matches(pattern, path))
    )
      throw new Error("Invalid settings read")
    return checkedRead(path, undefined, readSettings)
  }

  const readOnly = { get, info, projectTargets: !!options.projects, refresh: () => {} }
  let context = readOnly
  if (editable)
    context = {
      get,
      info,
      refresh,
      network: options.network,
      audioPlayback: process.platform === "darwin",
      secureFields: process.platform === "darwin",
      authAvailable,
      projectTargets: !!options.projects,
      setupTargets: installed,
      harnessTargets: installed && management,
      write: settingsWriter(options, management, authAvailable)
    }
  const manage = management ? context : readOnly
  const panels = settingsService(
    {
      skills: skillsPanel,
      clone: clonePanel,
      storage: storagePanel,
      ...projectPanels(options),
      projectLocations: projectLocations(
        manage,
        installed && (() => options.connections?.()?.settings?.() ?? []),
        () => confirmationScope.getStore() === true,
        options.projects
      ),
      sandboxes: sandboxesPanel,
      ...cloudPanels(
        { ...options, settingsConfirmed: () => confirmationScope.getStore() === true },
        context
      ),
      harnesses: harnessFleet(
        manage,
        installed && (() => options.connections?.()?.settings?.() ?? []),
        () => confirmationScope.getStore() === true
      ),
      updates: machineUpdateCenter(
        manage,
        installed && (() => options.connections?.()?.updates?.() ?? []),
        () => confirmationScope.getStore() === true
      ),
      privacy: async (api) => privacyPanel(api, await voiceEnabled(api.get).catch(() => false)),
      developer: developerPanel,
      voice: voicePanel
    },
    context
  )
  return (line) => {
    signal.throwIfAborted()
    return confirmationScope.run(confirmed(line), panels, line)
  }
}

export function settingsPutPath(path) {
  return puts.some((pattern) => matches(pattern, path))
}

function confirmed(line) {
  if (Buffer.byteLength(line) > requestLimit) return false
  try {
    return JSON.parse(line.slice("@settings-panel:".length))?.confirmed === true
  } catch {
    return false
  }
}

function matches(pattern, path) {
  if (typeof path !== "string" || path.length > 8192) return false
  if (!pattern.includes(":")) return path === pattern
  const parts = path.split("/")
  const expected = pattern.split("/")
  if (parts.length !== expected.length) return false
  return expected.every((key, index) => matchesPart(key, parts[index]))
}

function matchesPart(key, part) {
  if (!key.startsWith(":")) return key === part
  if (key === ":guide")
    return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(part)
  if (key === ":catalog") return catalogReadKind("plugins/catalog/" + part) === "catalog"
  if (key === ":harness" || key === ":account") return validId(part)
  if (key === ":multi") return canSwitchHarness(part)
  if (key === ":localProfile") return localProfile(part)
  let id
  try {
    id = decodeURIComponent(part)
  } catch {
    return false
  }
  if (!id.isWellFormed() || encodeURIComponent(id) !== part || !id.trim()) return false
  if (/[\\\p{Cc}]/u.test(id) || id.split("/").some((s) => s === "." || s === "..")) return false
  if (key === ":skill")
    return !id.startsWith(".") && !id.includes("/") && Buffer.byteLength(id) <= 1024
  if (key === ":machine") return validId(id) || (id.startsWith("cloud:") && validId(id.slice(6)))
  return key === ":id" && identifier(id)
}

async function readSettings(port, path, stop) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(7000)])
  let limit = path === "sync/settings" ? requestLimit : 16 * 1024 * 1024
  if (path === "storage") limit = 512 * 1024
  const response = await fetch("http://127.0.0.1:" + port + "/v1/" + path, {
    signal,
    redirect: "error"
  })
  if (response.status === 409 && matches("plugins/:id/accounts/:guide/guide", path)) {
    const detail = await confirmation(response, 409, 16384)
    if (detail?.code === "cloudSignInRequired") return new PluginAccountIssue()
    throw new Error("Unexpected plugin setup response")
  }
  return confirmation(response, 200, limit)
}

function settingsWriter(
  { record, checkMachine: verifyMachine, network, signal: stop, mode },
  management,
  authAvailable
) {
  function permitted(method, path, status) {
    if (path === "storage" || path === "storage/move")
      return (
        status === 200 &&
        confirmationScope.getStore() === true &&
        ((method === "PUT" && path === "storage") ||
          (method === "DELETE" && path === "storage/move"))
      )
    if (method === "DELETE" && typeof path === "string" && path.startsWith("projects/"))
      return (
        status === 204 &&
        /^projects\/[a-zA-Z0-9_-]{1,128}(?:\?deleteFiles=true)?$/.test(path) &&
        confirmationScope.getStore() === true
      )
    if (method === "PATCH" && matches("mcps/:id", path) && confirmationScope.getStore() !== true)
      return false
    if (typeof path === "string" && path.includes("/oauth-start?")) {
      const [target, ticket, extra] = path.split("?ticket=")
      return (
        method === "POST" &&
        status === 201 &&
        extra === undefined &&
        typeof ticket === "string" &&
        matches("mcps/:id/oauth-start", target) &&
        matchesPart(":guide", ticket) &&
        confirmationScope.getStore() === true
      )
    }
    if (path === "mcps" || path === "mcps/detect-auth")
      return (
        method === "POST" &&
        status === (path === "mcps" ? 201 : 200) &&
        confirmationScope.getStore() === true
      )
    if (matches("plugins/catalog/:catalog/install", path) || matches("plugins/:id/accounts", path))
      return method === "POST" && status === 200 && confirmationScope.getStore() === true
    if (path === "voice/previews")
      return method === "POST" && status === 201 && confirmationScope.getStore() === true
    if (path === "voice/settings" && confirmationScope.getStore() !== true) return false
    if (method === "PUT") return status === 200 && settingsPutPath(path)
    const accepts = ([verb, pattern, code]) =>
      method === verb && status === code && matches(pattern, path)
    if (changes.some(accepts)) return true
    if (authAvailable && signInWrite(method, path, status, confirmationScope.getStore() === true))
      return true
    if (!management || !managementChanges.some(accepts)) return false
    return mode !== "interactive" || confirmationScope.getStore() === true
  }

  return async function write(method, path, body, status) {
    if (!permitted(method, path, status)) throw new Error("Invalid settings change")
    const checkMachine = network && path === "cloud/direct-paths" ? network.verify : verifyMachine
    const url = "http://127.0.0.1:" + record.port + "/v1/" + path
    const signal = AbortSignal.any([stop, AbortSignal.timeout(30000)])
    const payload = jsonPayload(method, path, body)
    signal.throwIfAborted()
    await checkMachine()
    signal.throwIfAborted()
    const response = await fetch(url, { method, ...payload, signal, redirect: "error" })
    if (method === "POST" && response.status === 400 && matches("plugins/:id/accounts", path)) {
      const issue = await confirmation(response, 400, 16384)
      const key = issue?.details?.key
      await checkMachine()
      signal.throwIfAborted()
      if (
        issue?.code === "accountFieldInvalid" &&
        typeof key === "string" &&
        Object.hasOwn(body.values, key)
      )
        throw new PluginAccountIssue(key)
      throw new Error("Unexpected plugin account response")
    }
    const result = await confirmation(response, status, responseLimit)
    await checkMachine()
    signal.throwIfAborted()
    return result
  }
}

function jsonPayload(method, path, body) {
  if (path === "storage" && (!storageId(body?.diskId) || Object.keys(body).length !== 1))
    throw new Error("Invalid storage destination")
  const empty =
    method === "DELETE" ||
    (method === "POST" &&
      (path.endsWith("/oauth-disconnect") || path.includes("/oauth-start?ticket=")))
  if (empty && body === undefined) return {}
  if (
    body === undefined &&
    method === "POST" &&
    /^harnesses\/[^/]+\/accounts\/[^/]+\/(?:auth\/probe|logout)$/.test(path)
  )
    return {}
  if (body === undefined && /^harnesses\/[^/]+\/update$/.test(path)) return {}
  if (empty || !body || typeof body !== "object" || Array.isArray(body))
    throw new Error("Invalid settings body")
  const json = JSON.stringify(body)
  if (Buffer.byteLength(json) > requestLimit) throw new Error("Settings request too large")
  if (!isDeepStrictEqual(JSON.parse(json), body)) throw new Error("Invalid settings JSON")
  return { headers: { "Content-Type": "application/json" }, body: json }
}

async function confirmation(response, status, limit) {
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase()
  if (response.status !== status || (status !== 204 && type !== "application/json")) {
    await response.body?.cancel()
    throw new Error("Unexpected settings response")
  }
  if (status === 204) {
    const length = response.headers.get("content-length")
    if (response.body || response.headers.has("transfer-encoding") || (length && length !== "0"))
      throw new Error("Unexpected settings body")
    return undefined
  }
  return readJson(response, limit, true)
}
