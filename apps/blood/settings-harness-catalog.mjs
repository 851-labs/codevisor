import { createHash } from "node:crypto"

import { builtInHarness } from "./built-in-harness.mjs"
import { projectHarnesses } from "./harnesses.mjs"
import { validId } from "./records.mjs"

const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" })
const installers = new Map([
  ["brew", "Homebrew"],
  ["npm", "npm"],
  ["curl", "Installer script"],
  ["uv", "uv"]
])
const origins = new Map([
  ...installers,
  ["appBundle", "Desktop app"],
  ["standalone", "Standalone binary"]
])
const reportLabels = new Set([
  "Ready",
  "Disabled",
  "No report",
  "Installing…",
  "Waiting to install",
  "Syncing…"
])

export async function reports(get, serverId) {
  const [prefs, states] = await Promise.all([get("sync/harnesses"), get("sync/harness-readiness")])
  if (!documentFor(prefs, "harnesses") || !documentFor(states, "harness-readiness"))
    throw new Error("Missing harness reports.")
  const machines = states.entries.filter(
    (entry) => validId(entry?.key) && entry.key.toLowerCase() === serverId.toLowerCase()
  )
  const local =
    machines.length === 1 &&
    machines[0].key === serverId &&
    [false, undefined].includes(machines[0].deleted)
  const entries = local ? machines[0].value?.harnesses : []
  const versions = new Map()
  if (Array.isArray(entries)) {
    for (const row of entries) versions.set(row?.id, version(row?.version))
  }

  return projectHarnesses(serverId, prefs, states).map((row) => ({
    id: row.id,
    name: displayName(row.name) ?? "Unnamed harness",
    wanted: row.enabled,
    version: versions.get(row.id),
    status: reportLabels.has(row.status) ? row.status : "Needs attention"
  }))
}

export function catalog(data) {
  if (!Array.isArray(data)) throw new Error("Couldn’t read the harness list.")
  const seen = new Set()
  const items = data.map((row) => {
    if (!validId(row?.id) || seen.has(row.id.toLowerCase()))
      throw new Error("Couldn’t identify the local harnesses.")
    seen.add(row.id.toLowerCase())
    return harness(row)
  })
  return items.toSorted(
    (a, b) => Number(b.ready) - Number(a.ready) || order.compare(a.name, b.name)
  )
}

export function harness(row) {
  if (!validId(row?.id)) throw new Error("Couldn’t identify the harness.")
  const { id, source, enabled, readiness, lifecycle, settings, updateInfo } = row
  const name = displayName(row.name)
  const pref = settings?.global
  const wanted = row.desiredEnabled ?? pref?.enabled ?? enabled
  if (typeof enabled !== "boolean" || typeof wanted !== "boolean")
    throw new Error("Couldn’t read a harness preference.")
  const ready = readiness?.state === "ready"
  const supported = Boolean(name && source === "registry" && builtInHarness(id))
  const known = ready || readiness?.state === "unavailable"
  const phase = lifecycle === undefined ? "idle" : lifecycle?.phase
  const consistent = (pref?.enabled ?? wanted) === wanted && !(pref?.installed === false && wanted)
  const mutable = supported && known && consistent && (phase === "idle" || phase === "failed")
  return {
    id,
    name: name ?? "Unnamed harness",
    supported,
    accounts: typeof row.auth?.supportsMultipleAccounts === "boolean",
    mutable,
    enabled,
    wanted,
    ready,
    installed: pref?.installed,
    launch: row.launchKind,
    path: readiness?.path,
    version: version(readiness?.version),
    phase,
    failed: lifecycle?.failedPhase,
    target: version(lifecycle?.targetVersion),
    via: installers.get(lifecycle?.methodId),
    methods: mutable && !ready ? methods(row.installMethods) : [],
    update: updateDetails(updateInfo)
  }
}

export function bundleDetails(app) {
  if (!["Codex", "ChatGPT"].includes(app?.appName)) return undefined
  if (typeof app.bundlePath !== "string" || !app.bundlePath.endsWith("/" + app.appName + ".app"))
    return undefined
  return {
    name: app.appName,
    path: app.bundlePath,
    installed: version(app.installedVersion),
    latest: version(app.latestVersion),
    available: app.updateAvailable === true
  }
}

function documentFor(value, namespace) {
  return value?.namespace === namespace && Array.isArray(value.entries)
}

function displayName(name) {
  if (typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9 ]{0,79}$/.test(name)) return name.trim()
  return undefined
}

function version(value) {
  if (typeof value === "string" && /^v?\d[0-9A-Za-z.+_-]{0,63}$/.test(value)) return value
  return undefined
}

function updateDetails(info) {
  if (!info || typeof info.updateAvailable !== "boolean") return undefined
  const date = typeof info.checkedAt === "string" ? Date.parse(info.checkedAt) : NaN
  return {
    available: info.updateAvailable,
    installed: version(info.installedVersion),
    latest: version(info.latestVersion),
    origin: origins.get(info.installOrigin),
    checked: Number.isFinite(date) ? new Date(date).toISOString().slice(0, 10) : undefined,
    major: Boolean(info.notes)
  }
}

function methods(entries) {
  if (!Array.isArray(entries)) return []
  const result = []
  for (const [id, title] of installers) {
    const matching = entries.filter((m) => m?.id === id || m?.kind === id)
    const [method] = matching
    if (matching.length !== 1 || method.id !== id || method.kind !== id) continue
    if (method.available !== true || typeof method.command !== "string" || !method.command.trim())
      continue
    const revision = createHash("sha256").update(method.command).digest("hex")
    result.push({ id, title, recommended: method.recommended === true, revision })
  }
  return result.toSorted((a, b) => Number(b.recommended) - Number(a.recommended))
}
