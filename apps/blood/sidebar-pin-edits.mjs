import { isProxy } from "node:util/types"

import { isUuid } from "../../packages/db/src/ids.ts"
import { droppedPins, pinRequest } from "./pin-order.mjs"

const pinKey = "sidebar.pinnedWorkspaces"

export function syncedPins(document, ids) {
  return readPins(document, ids).pinned
}

export function pinEdits(document, ids, request) {
  const { active, order, pinned: current } = readPins(document, ids)
  const change = readChange(request, active)
  const requested = changedPins(current, change)
  const pinned = change.action ? requested : ids.filter((id) => requested.includes(id))
  if (current.includes(change.id) === change.pinned) return { pinned, edits: [] }
  const id = workspaceKey(change.id)
  const value = change.pinned ? order.concat(id) : order.filter((uuid) => workspaceKey(uuid) !== id)
  return { pinned, edits: [{ key: pinKey, value }] }
}

function readPins(document, ids) {
  const active = workspaceIndex(ids)
  const saved = workspaceIndex(pinPreference(document))
  const pinned = []
  for (const [uuid, id] of active) if (saved.has(uuid)) pinned.push(id)
  return { active, order: Array.from(saved.values()), pinned }
}

function workspaceIndex(ids) {
  const index = new Map()
  for (const id of list(ids)) {
    const key = workspaceKey(id)
    check(!index.has(key))
    index.set(key, id)
  }
  return index
}

function workspaceKey(id) {
  check(typeof id === "string" && isUuid(id))
  return id.toUpperCase()
}

function readChange(request, active) {
  const fields = record(request)
  for (const [key, value] of Object.entries(fields)) {
    check(typeof value === (key === "pinned" ? "boolean" : "string"))
  }
  const change = pinRequest("@pin:" + JSON.stringify(fields))
  check(change)
  if (change.action) check(identifier(change.revision))

  change.id = active.get(workspaceKey(change.id))
  check(change.id)
  if (change.anchor) {
    change.anchor = active.get(workspaceKey(change.anchor))
    check(change.anchor && change.anchor !== change.id)
  }
  return change
}

function changedPins(current, change) {
  const { id, pinned, action, anchor } = change
  if (!action) {
    if (current.includes(id) === pinned) return current
    if (pinned) return current.concat(id)
    return current.filter((item) => item !== id)
  }

  check(current.length > 0)
  if (anchor) check(current.includes(anchor) === pinned)
  return droppedPins(current, change) ?? current
}

function pinPreference(document) {
  const { namespace, entries } = record(document)
  check(namespace === "client-preferences")
  const keys = new Set()
  let pins = []
  for (const item of list(entries)) {
    const { key, value, deleted = false, timestamp } = record(item)
    check(identifier(key) && !keys.has(key))
    keys.add(key)
    check(typeof deleted === "boolean" && value !== undefined)
    checkTimestamp(timestamp)
    if (key === pinKey && !deleted) pins = value
  }
  return pins
}

function checkTimestamp(timestamp) {
  const { wallMs, counter, deviceId } = record(timestamp)
  check(Number.isSafeInteger(wallMs) && wallMs >= 0)
  check(Number.isSafeInteger(counter) && counter >= 0)
  check(identifier(deviceId))
}

function identifier(value) {
  return typeof value === "string" && /^[^\s\p{Cc}\p{Cf}\p{Cs}]+$/u.test(value)
}

function record(value) {
  check(value !== null && typeof value === "object" && !isProxy(value))
  const prototype = Object.getPrototypeOf(value)
  check(prototype === Object.prototype || prototype === null)
  const fields = Object.create(null)
  for (const key of Reflect.ownKeys(value)) {
    check(typeof key === "string")
    fields[key] = field(value, key)
  }
  return fields
}

function list(value) {
  check(!isProxy(value) && Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype)
  check(Reflect.ownKeys(value).length === value.length + 1)
  const items = []
  for (let index = 0; index < value.length; index++) items.push(field(value, index))
  return items
}

function field(object, key) {
  const property = Object.getOwnPropertyDescriptor(object, key)
  check(property?.enumerable && Object.hasOwn(property, "value") && property.value !== undefined)
  return property.value
}

function check(condition) {
  if (!condition) throw new Error("Invalid sidebar pins")
}
