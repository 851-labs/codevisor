import { validId } from "./records.mjs"

const readyLabel = "Ready"
const maxNameLength = 256

export function projectHarnesses(serverId, preferences, readiness) {
  if (!validId(serverId)) return []

  const reports = localReports(serverId, readiness)
  const rows = []
  for (const setting of managedSettings(preferences)) {
    const report = reports.get(setting.id.toLowerCase())
    if (report === null) continue
    if (report && report.id !== setting.id) continue
    if (report?.state === "uninstalling") continue

    const current = typeof report?.state === "string" ? report : undefined
    const name = displayName(current?.name) || setting.name
    const status = statusLabel(setting.enabled, current)
    rows.push({ ...setting, name, status, ready: status === readyLabel })
  }
  return rows
}

function managedSettings(preferences) {
  const settings = []
  for (const entry of entries(preferences, "harnesses").values()) {
    if (!managed(entry)) continue
    const { key: id, value } = entry
    const name = displayName(value.name) || registryName(id)
    settings.push({ id, name, enabled: value.enabled, installed: value.installed })
  }
  return settings.toSorted(compareSettings)
}

function managed(entry) {
  return (
    entry !== null &&
    off(entry.deleted) &&
    entry.value?.installed === true &&
    off(entry.value.uninstall) &&
    typeof entry.value.enabled === "boolean"
  )
}

function localReports(serverId, readiness) {
  const servers = entries(readiness, "harness-readiness")
  const entry = servers.get(serverId.toLowerCase())
  if (entry?.key !== serverId || !off(entry.deleted)) return new Map()
  return indexById(entry.value?.harnesses, "id")
}

function entries(document, namespace) {
  if (document?.namespace !== namespace) return new Map()
  return indexById(document.entries, "key")
}

function indexById(rows, field) {
  const index = new Map()
  if (!Array.isArray(rows)) return index
  for (const row of rows) {
    const id = row?.[field]
    if (!validId(id)) continue
    const key = id.toLowerCase()
    index.set(key, index.has(key) ? null : row)
  }
  return index
}

function off(flag) {
  return flag === undefined || flag === false
}

function statusLabel(enabled, report) {
  if (!enabled) return "Disabled"
  if (!report) return "No report"

  switch (report.state) {
    case "ready":
      if (report.installed !== undefined && report.installed !== true) return "No report"
      if (!off(report.needsSignIn)) return "No report"
      return readyLabel
    case "signInRequired":
      if (typeof report.reason === "string" && report.reason) return "Couldn’t check sign-in"
      return "Needs sign-in"
    case "blocked":
      return "Needs attention"
    case "installing":
      return "Installing…"
    case "notInstalled":
      return "Waiting to install"
    default:
      return "Syncing…"
  }
}

const nameOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" })

function compareSettings(a, b) {
  return nameOrder.compare(a.name, b.name) || a.id.localeCompare(b.id, "en")
}

function displayName(value) {
  if (typeof value !== "string" || value.length > maxNameLength) return ""
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return ""
  return value.trim()
}

const registryNames = new Map([
  ["opencode", "OpenCode"],
  ["gemini", "Gemini CLI"],
  ["goose", "goose"],
  ["blackbox", "Blackbox AI"],
  ["minimax-code", "MiniMax Code"],
  ["sigit", "siGit Code"],
  ["vtcode", "VT Code"],
  ["kiro", "Kiro CLI"],
  ["openhands", "OpenHands"]
])

function registryName(id) {
  const name = registryNames.get(id)
  if (name) return name
  const words = id.split(/[-_]+/).filter(Boolean)
  return words.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ") || id
}
