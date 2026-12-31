import { hash } from "node:crypto"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { isProfileRecord } from "./local-profile.mjs"
import { localProjectGroups, machineProjectGroups } from "./project-choices.mjs"
import { validId } from "./records.mjs"
import { relayProfile } from "./remote-checkout.mjs"
import { unique } from "./workspaces.mjs"

const version = "1"
const maxBytes = 64 * 1024
const digest = /^[a-f0-9]{64}$/

export function projectDefaults({ storage, info, navigation, projects, get }) {
  try {
    const { kind, id, machineId } = info
    const relay = relayProfile(info)
    const server = { kind, id, machineId, relay }
    if ((!relay && kind !== "local") || !validId(id) || !validId(machineId)) return unavailable()
    if (!current(server, navigation, 0) || !Array.isArray(projects)) return unavailable()

    const read = storage("project-defaults")
    const scope = relay ? stamp([id, relay]) : stamp([id, machineId])
    const saved = scopes(read().profile)[scope]
    const targets = installed(server, navigation, projects, scope)
    const cursor = navigation.eventCursor
    const change = changes({ info, server, get, cursor, targets, read, scope })
    return { initial: restore(targets, saved), change }
  } catch {
    return unavailable()
  }
}

function unavailable() {
  return { initial: { chosen: false, project: "", locations: [] }, change: async () => false }
}

function changes({ info, server, get, cursor, targets, read, scope }) {
  let busy = false
  return async function change(choice) {
    if (busy) return false
    busy = true
    try {
      if (!validChoice(choice)) return false
      const { project, location } = choice
      const target = targets.get(project)
      if (!target || (location && !target.git)) return false

      const listing = await get("navigation")
      if (!sameServer(info, server) || !current(server, listing, cursor)) return false
      cursor = listing.eventCursor
      if (project && freshKey(server, listing, scope, project) !== target.key) return false

      return persist(read, scope, target.key, location)
    } catch {
      return false
    } finally {
      busy = false
    }
  }
}

function sameServer(info, server) {
  return (
    relayProfile(info) === server.relay &&
    info.kind === server.kind &&
    info.id === server.id &&
    info.machineId === server.machineId
  )
}

function validChoice(choice) {
  return (
    isProfileRecord(choice) &&
    Object.keys(choice).length === 2 &&
    Object.hasOwn(choice, "project") &&
    Object.hasOwn(choice, "location") &&
    (choice.project === "" || validId(choice.project)) &&
    ["", "projectDirectory", "worktree"].includes(choice.location)
  )
}

function current(server, listing, cursor) {
  return (
    Array.isArray(listing?.projects) &&
    listing.deleted === undefined &&
    owned(server, listing) &&
    Number.isSafeInteger(listing.eventCursor) &&
    listing.eventCursor >= cursor
  )
}

function owned(server, row) {
  return (
    (row.serverId === undefined || row.serverId === server.id) &&
    (row.machineId === undefined || row.machineId === server.machineId)
  )
}

function members(server, navigation) {
  if (server.relay)
    return machineProjectGroups(server.id, navigation).flatMap((group) => group.members)
  return localProjectGroups(server, navigation).map((group) => group.primary)
}

function installed(server, navigation, projects, scope) {
  const offered = new Map(unique(projects).map((row) => [row.id, row]))
  const targets = new Map([["", { key: "", git: false }]])
  for (const primary of members(server, navigation)) {
    const { id, git } = primary
    const row = offered.get(id)
    if (!row || row.unavailable || row.git !== git) continue
    const key = projectKey(server, scope, primary)
    if (key) targets.set(id, { key, git })
  }
  return targets
}

function freshKey(server, listing, scope, id) {
  const member = members(server, listing).find((entry) => entry.id === id)
  if (!member) return undefined
  return projectKey(server, scope, member)
}

function projectKey(server, scope, { project, location, checkout, folder, git }) {
  if (!owned(server, project) || !owned(server, location)) return undefined
  if (checkout && (!owned(server, checkout) || checkout.deletedAt != null)) return undefined
  const { created, registered, path } = folder
  try {
    const identity = server.relay ?? checkoutIdentity(path).map(String)
    return stamp([
      scope,
      project.id,
      created,
      project.repoKey,
      location.id,
      registered,
      path,
      identity,
      git
    ])
  } catch {
    return undefined
  }
}

function stamp(fields) {
  return hash("sha256", JSON.stringify(fields))
}

function restore(targets, saved) {
  const initial = { chosen: false, project: "", locations: [] }
  if (!saved) return initial
  for (const [project, { key, git }] of targets) {
    if (key === saved.project) {
      initial.chosen = true
      initial.project = project
    }
    if (git && Object.hasOwn(saved.locations, key))
      initial.locations.push({ project, worktree: saved.locations[key] })
  }
  return initial
}

function persist(read, scope, project, location) {
  const { profile, save } = read()
  const entries = scopes(profile)
  const locations = { ...entries[scope]?.locations }
  if (location) locations[project] = location === "worktree"

  const next = { version, scopes: { ...entries, [scope]: { project, locations } } }
  if (tooLarge(next)) return false
  Object.assign(profile, next)
  save()
  return true
}

function tooLarge(profile) {
  return Buffer.byteLength(JSON.stringify(profile)) + 1 > maxBytes
}

function scopes(profile) {
  if (!isProfileRecord(profile)) throw new Error("Invalid project defaults")
  const count = Object.keys(profile).length
  if (!count) return {}
  if (
    count !== 2 ||
    profile.version !== version ||
    !isProfileRecord(profile.scopes) ||
    tooLarge(profile) ||
    !Object.entries(profile.scopes).every(validScope)
  )
    throw new Error("Invalid project defaults")
  return profile.scopes
}

function validScope([key, entry]) {
  return (
    digest.test(key) &&
    isProfileRecord(entry) &&
    Object.keys(entry).length === 2 &&
    typeof entry.project === "string" &&
    (entry.project === "" || digest.test(entry.project)) &&
    isProfileRecord(entry.locations) &&
    Object.entries(entry.locations).every(
      ([id, worktree]) => digest.test(id) && typeof worktree === "boolean"
    )
  )
}
