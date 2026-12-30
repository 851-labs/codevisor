import { isProfileRecord, parseProfile } from "./local-profile.mjs"
import { validId } from "./records.mjs"
import { inSavedOrder } from "./section-order.mjs"

const prefix = "@pin:"
const maxToggleBytes = 256
const maxDropBytes = 2048

export function pinRequest(line) {
  if (typeof line !== "string" || !line.startsWith(prefix)) return undefined
  const size = Buffer.byteLength(line)
  if (size > maxDropBytes) return undefined
  const value = parseProfile(line.slice(prefix.length), "pin request")
  if (!isProfileRecord(value) || !validId(value.id) || typeof value.pinned !== "boolean")
    return undefined

  const fields = Object.keys(value).length
  if (fields === 2 && size <= maxToggleBytes) return value
  if (fields !== 6 || !validDestination(value)) return undefined
  return value
}

export function visiblePins(keys, inherited, { pins, order }) {
  const overrides = new Map(pins.map((item) => [item.key, item.pinned]))
  const ids = []
  for (const [id, key] of keys) {
    if (overrides.get(key) ?? inherited.has(id.toLowerCase())) ids.push(id)
  }
  return inSavedOrder(ids, order, (id) => keys.get(id))
}

export function droppedPins(pins, { id, pinned, anchor, action }) {
  if (!pins.length || (anchor && pins.includes(anchor) !== pinned)) return undefined
  const next = pins.filter((pin) => pin !== id)
  if (!pinned) return pins.includes(id) ? next : undefined
  if (action === "assign" && pins.includes(id)) return undefined

  let at = next.length
  if (anchor) at = next.indexOf(anchor) + (action === "after" ? 1 : 0)
  if (pins.indexOf(id) === at) return undefined
  next.splice(at, 0, id)
  return next
}

export function pinUpdate(keys, order, pins, next, { id, pinned }) {
  const key = keys.get(id)
  const pin = pins.includes(id) === pinned ? undefined : { key, pinned }
  const ranked = next.map((item) => keys.get(item))
  const visible = new Set(ranked)
  const saved = order.filter((item) => pinned || item !== key)
  if (!pinned) {
    const remaining = Array.from(keys.values()).filter((item) => visible.has(item))
    const projected = inSavedOrder(remaining, saved, (item) => item)
    if (projected.every((item, index) => item === ranked[index])) return { pin, order: saved }
  }

  let index = 0
  for (const [slot, item] of saved.entries()) {
    if (visible.has(item)) saved[slot] = ranked[index++]
  }
  return { pin, order: saved.concat(ranked.slice(index)) }
}

function validDestination({ id, pinned, action, key, anchor, revision }) {
  if (typeof revision !== "string" || !revision) return false
  if (typeof key !== "string" || pinned !== (key === "pinned")) return false
  if (!pinned && key !== "list" && !/^section:[a-z0-9_-]{1,128}$/.test(key)) return false
  if (action === "assign") return anchor === ""
  return (action === "before" || action === "after") && validId(anchor) && anchor !== id
}
