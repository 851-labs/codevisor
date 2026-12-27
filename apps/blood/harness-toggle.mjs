import { createHash } from "node:crypto"

import { latestSyncTimestamp, nextSyncTimestamp } from "../../packages/sync/src/entries.ts"
import { validId } from "./records.mjs"

const route = "sync/harnesses"
let pending = false

export async function toggleHarness({ get, put, deviceId, request, now = Date.now }) {
  if (pending) throw new Error("A harness change is already in progress.")
  if (!validRequest(request) || !identifier(deviceId)) throw new Error("Invalid harness request.")
  const { id, enabled, revision: expected } = request

  pending = true
  try {
    const document = await get(route)
    const current = installedEntry(document, id)
    if (!current) throw new Error("Could not verify a unique installed harness preference.")
    if (revision(current) !== expected) throw new Error("The harness preference changed.")
    if (current.value.enabled === enabled)
      return { id, enabled, revision: expected, changed: false }

    const timestamp = nextTimestamp(document.entries, deviceId, now())
    const value = { ...current.value, enabled, uninstall: false }
    const saved = await merge(put, { key: id, value, timestamp })
    return { id, enabled, revision: saved, changed: true }
  } finally {
    pending = false
  }
}

export function revision({ key, value, timestamp }) {
  const original = JSON.stringify(ordered([key, value, timestamp]))
  return createHash("sha256").update(original).digest("hex")
}

async function merge(put, entry) {
  const expected = revision(entry)
  const document = await put(route, { entries: [entry] })
  const saved = installedEntry(document, entry.key)
  if (!saved || revision(saved) !== expected)
    throw new Error("The server did not confirm the harness change.")
  return expected
}

function validRequest(request) {
  return (
    record(request) &&
    Object.keys(request).every((key) => ["id", "enabled", "revision"].includes(key)) &&
    validId(request.id) &&
    typeof request.enabled === "boolean" &&
    typeof request.revision === "string" &&
    request.revision.length > 0
  )
}

function installedEntry(document, id) {
  if (!record(document) || document.namespace !== "harnesses") return undefined
  if (!Array.isArray(document.entries)) return undefined

  const keys = new Set()
  let target
  for (const entry of document.entries) {
    if (!validEntry(entry)) return undefined
    const key = entry.key.toLowerCase()
    if (keys.has(key)) return undefined
    keys.add(key)
    if (entry.key === id) target = entry
  }
  if (!target || target.deleted || !managed(target.value)) return undefined
  return target
}

function validEntry(entry) {
  return (
    record(entry) &&
    identifier(entry.key) &&
    Object.hasOwn(entry, "value") &&
    (!Object.hasOwn(entry, "deleted") || typeof entry.deleted === "boolean") &&
    validTimestamp(entry.timestamp)
  )
}

function managed(value) {
  return (
    record(value) &&
    typeof value.enabled === "boolean" &&
    value.installed === true &&
    (!Object.hasOwn(value, "uninstall") || value.uninstall === false) &&
    (!Object.hasOwn(value, "name") || typeof value.name === "string") &&
    (!Object.hasOwn(value, "symbolName") || typeof value.symbolName === "string")
  )
}

function nextTimestamp(entries, deviceId, now) {
  const timestamp = nextSyncTimestamp(deviceId, latestSyncTimestamp(entries), now)
  if (!validTimestamp(timestamp)) throw new Error("Cannot advance the harness sync timestamp.")
  return timestamp
}

function validTimestamp(timestamp) {
  return (
    record(timestamp) &&
    Number.isSafeInteger(timestamp.wallMs) &&
    timestamp.wallMs >= 0 &&
    Number.isSafeInteger(timestamp.counter) &&
    timestamp.counter >= 0 &&
    identifier(timestamp.deviceId)
  )
}

function identifier(value) {
  return typeof value === "string" && /^[^\s\p{Cc}\p{Cs}]+$/u.test(value)
}

function record(value) {
  return (
    value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
  )
}

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered)
  if (record(value)) {
    const keys = Object.keys(value).toSorted()
    return Object.fromEntries(keys.map((key) => [key, ordered(value[key])]))
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") return value
  if (Number.isSafeInteger(value)) return value
  if (Number.isFinite(value) && !Number.isInteger(value)) return value
  throw new Error("Invalid harness preference data.")
}
