import { isProfileRecord, localProfile } from "./local-profile.mjs"

const maxPins = 512

export function workspacePins(repo) {
  const readProfile = localProfile(repo, "workspace-pins")

  function load() {
    return snapshot().pins
  }

  function set(change) {
    const pin = workspacePin(change)
    const { profile, save } = readProfile()
    const { pins } = readPins(profile)
    if (!updatePin(profile, pin)) return pins
    save()
    return profile.pins.map(workspacePin)
  }

  function snapshot() {
    const { profile, save } = readProfile()
    const { pins, order } = readPins(profile)

    function commit(change, complete) {
      const previous = { ...profile }
      if (change.pin) updatePin(profile, workspacePin(change.pin))
      const next = pinOrder(change.order)
      if (next.length) profile.order = next
      else delete profile.order

      const expected = JSON.stringify(profile)
      function verify() {
        const saved = readProfile().profile
        if (JSON.stringify(saved) !== expected) throw new Error("Workspace pins changed")
        return readPins(saved)
      }

      try {
        save()
        return complete(verify)
      } catch (error) {
        restorePins(readProfile, previous, expected)
        throw error
      }
    }

    return { pins, order, commit }
  }

  return { load, set, snapshot }
}

function restorePins(readProfile, previous, expected) {
  const { profile, save } = readProfile()
  if (JSON.stringify(profile) !== expected) return
  for (const field of ["pins", "order"]) {
    if (Object.hasOwn(previous, field)) profile[field] = previous[field]
    else delete profile[field]
  }
  save()
}

function digest(key) {
  return typeof key === "string" && /^[0-9a-f]{64}$/.test(key)
}

function workspacePin(value) {
  if (!isProfileRecord(value)) throw new Error("Invalid workspace pin")
  const { key, pinned } = value
  if (!digest(key)) throw new Error("Invalid workspace pin key")
  if (typeof pinned !== "boolean") throw new Error("Expected a boolean pinned flag")
  return { key, pinned }
}

function readPins({ pins: entries = [], order = [] }) {
  if (!Array.isArray(entries)) throw new Error("Invalid workspace pins")
  if (entries.length > maxPins) throw new Error("Too many workspace pins")

  const pins = entries.map(workspacePin)
  const keys = new Set(pins.map((pin) => pin.key))
  if (keys.size !== pins.length) throw new Error("Duplicate workspace pin key")
  return { pins, order: pinOrder(order) }
}

function pinOrder(order) {
  if (!Array.isArray(order) || !order.every(digest)) throw new Error("Invalid workspace pin order")
  if (order.length > maxPins) throw new Error("Too many ordered workspace pins")
  if (new Set(order).size !== order.length) throw new Error("Duplicate ordered workspace pin")
  return order.slice()
}

function updatePin(profile, pin) {
  const entries = profile.pins?.slice() ?? []
  const index = entries.findIndex((item) => item.key === pin.key)
  if (entries[index]?.pinned === pin.pinned) return false
  if (index < 0 && entries.length >= maxPins) throw new Error("Too many workspace pins")
  if (index < 0) entries.push(pin)
  else replacePin(entries, index, pin)
  profile.pins = entries
  return true
}

function replacePin(entries, index, pin) {
  const [previous] = entries.splice(index, 1)
  entries.push({ ...previous, ...pin })
}
