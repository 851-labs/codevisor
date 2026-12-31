import { read } from "./worktree-http.mjs"

export async function updateReport(port, parent, timeout) {
  const signal = timeout ? AbortSignal.any([parent, AbortSignal.timeout(timeout)]) : parent
  const [catalog, run] = await Promise.all([
    read(port, "harnesses?include=lifecycle", 2 * 1024 * 1024, signal, true),
    coordination(port, signal)
  ])
  signal.throwIfAborted()
  return projectUpdates(catalog, run)
}

async function coordination(port, signal) {
  try {
    const state = await read(port, "updates/run", 128 * 1024, signal, true)
    ensure(record(state))
    return state
  } catch (error) {
    if (error?.status === 404) return null
    throw error
  }
}

const maxHarnesses = 256
const maxIdLength = 128
const maxNameLength = 256
const maxVersionLength = 128
const operations = new Set(["installing", "updating", "uninstalling"])

export function projectUpdates(catalog, run) {
  const progress = runProgress(run)
  const items = harnessUpdates(catalog, progress.activeIds)
  const count = items.filter((item) => item.available).length
  const installing = progress.installing || items.some((item) => item.active)
  return { count, installing, items }
}

function harnessUpdates(catalog, activeIds) {
  ensure(boundedList(catalog))
  const seen = new Set()
  const items = []
  for (const harness of catalog) {
    ensure(record(harness))
    const id = uniqueId(harness.id, seen)
    const name = harnessName(harness.name)

    const { installed, latest, available } = versions(harness.updateInfo)
    const active = harnessActive(harness.lifecycle, activeIds.has(id))
    const listed = listedUpdate(id, harness.settings, available)
    if (active || listed) items.push({ id, name, installed, latest, available, active })
  }
  return items
}

function listedUpdate(id, settings, available) {
  if (settings != null) ensure(record(settings))
  const preference = settings?.global
  if (preference != null) ensure(record(preference))
  const installed = preference?.installed
  if (installed != null) ensure(typeof installed === "boolean")
  return available && !id.startsWith("custom:") && installed !== false
}

function versions(info) {
  if (info === undefined) return { installed: "", latest: "", available: false }
  ensure(record(info))
  ensure(typeof info.updateAvailable === "boolean")
  return {
    installed: version(info.installedVersion),
    latest: version(info.latestVersion),
    available: info.updateAvailable
  }
}

function version(value) {
  if (value == null) return ""
  ensure(boundedString(value, maxVersionLength))
  ensure(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(value))
  return value
}

function harnessActive(lifecycle, activeInRun) {
  if (lifecycle == null) return activeInRun
  ensure(record(lifecycle))
  const { phase, failedPhase } = lifecycle
  if (failedPhase != null) ensure(operations.has(failedPhase))

  const working = operations.has(phase) || phase === "pendingUpdate"
  if (working) return true
  if (phase === "idle") return activeInRun

  ensure(phase === "failed")
  const failedUpdate = failedPhase == null || failedPhase === "updating"
  return !failedUpdate && activeInRun
}

function runProgress(run) {
  if (run == null) return { installing: false, activeIds: new Set() }
  ensure(record(run))
  const { state, harnessIds, currentHarnessId } = run

  ensure(boundedList(harnessIds))
  const seen = new Set()
  for (const id of harnessIds) uniqueId(id, seen)
  if (currentHarnessId != null) ensure(harnessIds.includes(currentHarnessId))

  switch (state) {
    case "pausing":
    case "continuing":
      return { installing: true, activeIds: new Set(harnessIds) }
    case "updating":
      return { installing: true, activeIds: new Set(currentHarnessId ? [currentHarnessId] : []) }
    case "idle":
    case "restarting":
    case "holding":
      return { installing: state !== "idle", activeIds: new Set() }
    default:
      throw new Error("Invalid worktree update run")
  }
}

function uniqueId(id, seen) {
  ensure(boundedString(id, maxIdLength))
  ensure(/^(?:custom:)?[A-Za-z0-9_-]+$/.test(id))
  const key = id.toLowerCase()
  if (seen.has(key)) throw new Error("Duplicate harness ID")
  seen.add(key)
  return id
}

function harnessName(value) {
  ensure(boundedString(value, maxNameLength))
  ensure(!/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}/\\@]/u.test(value))
  const name = value.trim()
  ensure(name.length > 0)
  return name
}

function boundedString(value, limit) {
  return typeof value === "string" && value.length <= limit
}

function boundedList(value) {
  return Array.isArray(value) && value.length <= maxHarnesses
}

function record(value) {
  if (value === null || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function ensure(condition) {
  if (!condition) throw new Error("Invalid worktree update data")
}
