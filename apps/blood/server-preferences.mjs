import { isProxy } from "node:util/types"

const maxEntries = 256
const maxIdentifierLength = 256
const retentionChoices = ["7-days", "30-days", "90-days", "never"]
const supported = new Map([
  ["archivedChatRetention", { field: "retention", read: retention }],
  ["shareAnalytics", { field: "analytics", read: privacy }],
  ["shareCrashReports", { field: "crash_reports", read: privacy }]
])

export function serverPreferences(payload) {
  const entries = settingsEntries(payload)
  const result = { retention: "30-days", analytics: "unset", crash_reports: "unset" }
  const seen = new Set()

  for (let index = 0; index < entries.length; index++) {
    const { key, value, deleted } = syncEntry(field(entries, index))
    const preference = supported.get(key)
    if (!preference) continue

    ensure(!seen.has(key))
    seen.add(key)
    if (!deleted) result[preference.field] = preference.read(value)
  }
  return result
}

function retention(value) {
  const choice = retentionChoices.find((option) => option === value)
  ensure(choice !== undefined)
  return choice
}

function privacy(value) {
  ensure(typeof value === "boolean")
  return value ? "on" : "off"
}

function settingsEntries(payload) {
  ensure(record(payload))
  ensure(field(payload, "namespace") === "settings")

  const entries = field(payload, "entries")
  ensure(!isProxy(entries))
  ensure(Array.isArray(entries))
  ensure(entries.length <= maxEntries)
  return entries
}

function syncEntry(entry) {
  ensure(record(entry))
  const key = field(entry, "key")
  ensure(identifier(key))
  ensure(validTimestamp(field(entry, "timestamp")))

  const deleted = field(entry, "deleted", false)
  ensure(typeof deleted === "boolean")
  return { key, value: field(entry, "value"), deleted }
}

function validTimestamp(timestamp) {
  return (
    record(timestamp) &&
    clockPart(field(timestamp, "wallMs")) &&
    clockPart(field(timestamp, "counter")) &&
    identifier(field(timestamp, "deviceId"))
  )
}

function clockPart(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function identifier(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxIdentifierLength &&
    !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
}

function record(value) {
  if (value === null || typeof value !== "object") return false
  if (isProxy(value) || Array.isArray(value)) return false

  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function field(object, key, fallback) {
  const property = Object.getOwnPropertyDescriptor(object, key)
  const value = property ? property.value : fallback
  ensure(value !== undefined)
  return value
}

function ensure(condition) {
  if (!condition) throw new Error("Invalid server preferences")
}
