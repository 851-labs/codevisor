import { lstatSync } from "node:fs"
import { join } from "node:path"

import { isProfileRecord, localProfile } from "./local-profile.mjs"

const profileName = "general-preferences"
const route = "@preferences"
const prefix = route + ":"
const maxRequestBytes = 256
const requestFields = ["key", "value"]
export const generalDefaults = {
  menu_bar: false,
  ask_quit: true,
  ask_working: true,
  appearance: "system"
}
const requiredKeys = Object.keys(generalDefaults)
const widthBounds = new Map([
  ["sidebar_width", [260, 360]],
  ["inspector_width", [220, 400]]
])
const preferenceKeys = new Set([
  ...requiredKeys,
  "notifications",
  "notice_banners",
  "notice_sounds",
  "finished_tone",
  "action_tone",
  ...widthBounds.keys(),
  "sidebar_grouping",
  "sidebar_pr",
  "sidebar_machine",
  "sidebar_status",
  "sidebar_project",
  "sidebar_branch",
  "sidebar_handle"
])
const appearances = ["system", "light", "dark"]
const switches = [true, false]
const tones = new Set([
  "Glass",
  "Ping",
  "Pop",
  "Hero",
  "Basso",
  "Blow",
  "Bottle",
  "Frog",
  "Funk",
  "Morse",
  "Purr",
  "Sosumi",
  "Submarine",
  "Tink"
])

function isTone(key) {
  return key === "finished_tone" || key === "action_tone"
}

function customTone(value) {
  return typeof value === "string" && /^custom-[1-9][0-9]{14}$/u.test(value)
}

function validTone(value) {
  return (
    tones.has(value) ||
    customTone(value) ||
    (typeof value === "string" && /^system-1[0-9]{15}$/u.test(value))
  )
}

export function generalPreferences(repo) {
  let readProfile
  try {
    readProfile = localProfile(repo, profileName)
  } catch {
    return { load: unavailable, change: reject }
  }

  function current() {
    const snapshot = readProfile()
    const { profile } = snapshot
    if (missingProfile(repo, profile)) Object.assign(profile, generalDefaults)
    decodePreferences(profile)
    return snapshot
  }

  function load() {
    try {
      return { preferences: current().profile, preferences_error: false }
    } catch {
      return unavailable()
    }
  }

  function change(line) {
    try {
      const request = parseRequest(line)
      if (!request) return reject()

      const { key, value } = request
      const { profile, save } = current()
      if (key === "forget_tone") {
        if (profile.finished_tone === value || profile.action_tone === value) {
          if (profile.finished_tone === value) profile.finished_tone = "Glass"
          if (profile.action_tone === value) profile.action_tone = "Ping"
          save()
        }
      } else if (profile[key] !== value) {
        profile[key] = value
        save()
      }

      return { route, ok: true, key, preferences: profile }
    } catch {
      return reject()
    }
  }

  return { load, change }
}

function unavailable() {
  return { preferences: { ...generalDefaults }, preferences_error: true }
}

function reject() {
  return { route, ok: false }
}

function missingProfile(repo, profile) {
  if (Object.keys(profile).length !== 0) return false
  const path = join(repo, "tmp", "blood", "profile", profileName + ".json")
  return !lstatSync(path, { throwIfNoEntry: false })
}

function decodePreferences(profile) {
  if (!requiredKeys.every((key) => Object.hasOwn(profile, key)))
    throw new Error("Incomplete Blood general preferences")

  for (const [key, value] of Object.entries(profile)) {
    if (!preferenceKeys.has(key)) throw new Error("Unknown Blood general preference")
    if (widthBounds.has(key)) {
      if (!JSON.isRawJSON(value)) throw new Error("Expected a numeric Blood column width")
      profile[key] = columnWidth(key, value.rawJSON)
    } else if (isTone(key) ? !validTone(value) : !choices(key).includes(value))
      throw new Error("Invalid Blood general preference")
  }
}

function columnWidth(key, text) {
  const [min, max] = widthBounds.get(key)
  const width = Number(text)
  const valid = Number.isInteger(width) && String(width) === text && width >= min && width <= max
  if (!valid) throw new Error("Invalid Blood column width")
  return width
}

function choices(key) {
  if (key === "sidebar_grouping") return ["automatic", "flat", "project", "machine"]
  return key === "appearance" ? appearances : switches
}

function parseRequest(line) {
  if (!validLine(line)) return undefined

  const text = line.slice(prefix.length)
  const request = JSON.parse(text)
  if (!isProfileRecord(request)) return undefined
  if (!requestFields.every((field) => Object.hasOwn(request, field))) return undefined

  const outsideStrings = text.replace(/"(?:[^"\\]|\\.)*"/gu, "")
  if (outsideStrings.match(/:/g)?.length !== requestFields.length) return undefined

  const { key, value } = request
  if (key === "forget_tone" && customTone(value)) return { key, value }
  if (!preferenceKeys.has(key)) return undefined
  if (typeof value !== "string") return undefined
  if (isTone(key)) return validTone(value) ? { key, value } : undefined
  if (widthBounds.has(key)) return { key, value: columnWidth(key, value) }
  const choice = choices(key).find((option) => String(option) === value)
  if (choice === undefined) return undefined
  return { key, value: choice }
}

function validLine(line) {
  return (
    typeof line === "string" &&
    line.length <= maxRequestBytes &&
    line.startsWith(prefix) &&
    Buffer.byteLength(line) <= maxRequestBytes &&
    !/[\r\n]/u.test(line)
  )
}
