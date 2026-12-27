import { isProfileRecord, localProfile } from "./local-profile.mjs"

const maxPins = 512

export function workspacePins(repo) {
  const readProfile = localProfile(repo, "workspace-pins")

  function load() {
    return workspaceOverrides(readProfile().profile)
  }

  function set(change) {
    const pin = workspacePin(change)
    const { profile, save } = readProfile()
    const pins = workspaceOverrides(profile)
    const index = pins.findIndex((item) => item.key === pin.key)
    if (pins[index]?.pinned === pin.pinned) return pins

    upsertPin(profile.pins, index, pin)
    save()
    return profile.pins.map(workspacePin)
  }

  return { load, set }
}

function workspacePin(value) {
  if (!isProfileRecord(value)) throw new Error("Invalid workspace pin")
  const { key, pinned } = value
  const validKey = typeof key === "string" && /^[0-9a-f]{64}$/.test(key)
  if (!validKey) throw new Error("Invalid workspace pin key")
  if (typeof pinned !== "boolean") throw new Error("Expected a boolean pinned flag")
  return { key, pinned }
}

function workspaceOverrides(profile) {
  if (profile.pins === undefined) profile.pins = []
  const entries = profile.pins
  if (!Array.isArray(entries)) throw new Error("Invalid workspace pins")
  if (entries.length > maxPins) throw new Error("Too many workspace pins")

  const pins = entries.map(workspacePin)
  const keys = new Set(pins.map((pin) => pin.key))
  if (keys.size !== pins.length) throw new Error("Duplicate workspace pin key")
  return pins
}

function upsertPin(entries, index, pin) {
  if (index === -1) {
    if (entries.length >= maxPins) throw new Error("Too many workspace pins")
    entries.push(pin)
    return
  }

  const [previous] = entries.splice(index, 1)
  entries.push({ ...previous, ...pin })
}
