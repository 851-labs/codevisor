import { hash } from "node:crypto"

import { localFolder } from "./launch-project.mjs"
import { isProfileRecord, localProfile } from "./local-profile.mjs"
import { machineProjectGroups } from "./project-choices.mjs"
import { validId } from "./records.mjs"
import { relayProfile } from "./remote-checkout.mjs"
import { display, unique } from "./workspaces.mjs"

const route = "@project-star"
const maxOverrides = 512
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

export function projectStars({ repo, info, navigation, view, preferences, get }) {
  const rows = unique(view.projects)
    .filter((row) => !row.unavailable)
    .map(({ id, name }) => ({ id, name }))
  const targets = projectTargets(info, navigation, rows)
  const inherited = inheritedStars(preferences, targets)
  const { read, stars } = openProfile(repo, targets, inherited)

  view.project_stars = [...stars]
  delete view.project_star_error
  delete view.can_star_projects
  if (!read) view.project_star_error = true

  const interactive = read && targets.has("") && typeof get === "function"
  if (!interactive) return { change: reject }
  view.can_star_projects = true

  const requests = starRequests(targets)
  let known = stars
  let cursor = navigation.eventCursor
  let busy = false

  async function verify() {
    const listing = await get("navigation")
    const fresh = projectTargets(info, listing, rows, cursor)
    if (fresh.has("")) cursor = listing.eventCursor
    for (const [id, target] of fresh) {
      if (targets.get(id)?.key !== target.key) fresh.delete(id)
    }
    return fresh
  }

  async function change(raw) {
    const request = requests.get(raw)
    if (!request || busy) return reject()

    busy = true
    try {
      const fresh = await verify()
      if (!fresh.has(request.id)) return reject()

      const updated = saveStar(read, fresh, inherited, known, request)
      if (!updated) return reject()
      known = updated

      const { id, favorite } = request
      return { route, ok: true, key: id, enabled: favorite, project_stars: [...updated] }
    } catch {
      return reject()
    } finally {
      busy = false
    }
  }

  return { change }
}

async function reject() {
  return { route, ok: false }
}

function starRequests(targets) {
  const requests = new Map()
  for (const id of targets.keys()) {
    for (const favorite of [true, false]) {
      const change = { id, favorite }
      requests.set(route + ":" + JSON.stringify(change), change)
    }
  }
  return requests
}

function projectTargets(info, listing, rows, cursor) {
  const targets = new Map()
  if (!localServer(info) || !currentSnapshot(listing, cursor)) return targets
  targets.set("", { group: "no-project", key: localKey(info, [""]) })

  const locations = distinctLocations(listing.projects, info.id)
  const offered = relayProfile(info)
    ? connectedTargets(info.id, listing, rows)
    : representatives(listing.projects, rows)
  for (const project of offered) {
    const target = localTarget(info, project, locations)
    if (target) targets.set(project.id, target)
  }
  return targets
}

function connectedTargets(id, listing, rows) {
  const offered = new Set(rows.map((row) => row.id))
  return machineProjectGroups(id, listing)
    .flatMap((group) => group.members)
    .filter((member) => offered.has(member.id))
    .map((member) => member.project)
}

function representatives(listed, rows) {
  const projects = new Map(unique(listed).map((project) => [project.id, project]))
  const projected = rows.flatMap(({ id, name }) => {
    const project = projects.get(id)
    if (!project || display(project.name) !== name) return []
    return [project]
  })
  return unambiguous(projected, (project) => project.repoKey ?? project)
}

function distinctLocations(projects, server) {
  const locations = projects.flatMap((project) => {
    if (!Array.isArray(project?.locations)) return []
    return project.locations
  })
  const distinct = new Set(unique(locations))
  const local = locations.filter(
    (row) =>
      validId(row?.serverId) &&
      row.serverId.toLowerCase() === server.toLowerCase() &&
      row.retiredAt == null
  )
  const folders = unambiguous(local, (row) => row.folderPath)
  const active = folders.filter((row) => distinct.has(row) && row.deletedAt == null)
  return new Set(active.map((row) => row.id))
}

function unambiguous(rows, key) {
  const groups = Map.groupBy(rows, key)
  return [...groups.values()].filter((members) => members.length === 1).flat()
}

function localServer(info) {
  return (
    validId(info?.id) &&
    validId(info.machineId) &&
    (info.kind === undefined || info.kind === "local" || Boolean(relayProfile(info)))
  )
}

function currentSnapshot(listing, cursor) {
  if (!Array.isArray(listing?.projects) || listing.deleted !== undefined) return false
  const next = listing.eventCursor
  if (next === undefined) return cursor === undefined
  return Number.isSafeInteger(next) && next >= (cursor ?? 0)
}

function localTarget(info, project, locations) {
  if (project.serverId !== undefined && project.serverId !== info.id) return undefined
  if (project.repoKey != null && !validRepoKey(project.repoKey)) return undefined
  if (project.deletedAt != null || project.isCloning || project.cloning) return undefined

  try {
    const folder = localFolder([project], info.id, project.id, false)
    const { created, location, registered, path } = folder
    if (!locations.has(location)) return undefined
    const key = localKey(info, [project.id, created, location, registered, path, project.repoKey])
    return { key, group: swiftGroup(info.id, project) }
  } catch {
    return undefined
  }
}

function validRepoKey(key) {
  return typeof key === "string" && key.length > 0 && key.trim() === key && !/\p{Cc}/u.test(key)
}

function localKey(info, identity) {
  const scope = relayProfile(info)
  const host = scope ? ["connected", info.id, scope] : [info.id, info.machineId]
  return hash("sha256", JSON.stringify([...host, ...identity]))
}

function swiftGroup(server, { id, repoKey }) {
  if (repoKey != null) return "repo|" + repoKey
  if (uuid.test(id)) return "project|" + server + "|" + id.toUpperCase()
  return undefined
}

function inheritedStars(document, targets) {
  const stars = new Set()
  if (document?.namespace !== "client-preferences") return stars
  if (!Array.isArray(document.entries)) return stars

  const entries = document.entries.filter((entry) => entry?.key === "composer.favoriteProjects")
  if (entries.length !== 1) return stars
  const [entry] = entries
  if (entry.deleted !== undefined && entry.deleted !== false) return stars
  if (!Array.isArray(entry.value)) return stars

  const groups = new Map()
  for (const [id, target] of targets) {
    if (target.group) groups.set(target.group, id)
  }
  for (const group of entry.value) {
    const id = groups.get(group)
    if (id !== undefined) stars.add(id)
  }
  return stars
}

function openProfile(repo, targets, inherited) {
  try {
    const read = localProfile(repo, "project-stars")
    const entries = overrides(read().profile)
    return { read, stars: orderedStars(targets, inherited, entries) }
  } catch {
    return { stars: inherited }
  }
}

function orderedStars(targets, inherited, entries) {
  const stars = new Set([...inherited].filter((id) => targets.has(id)))
  const ids = new Map()
  for (const [id, target] of targets) ids.set(target.key, id)
  for (const { key, favorite } of entries) {
    const id = ids.get(key)
    if (id === undefined) continue
    stars.delete(id)
    if (favorite) stars.add(id)
  }
  return stars
}

function saveStar(read, targets, inherited, known, { id, favorite }) {
  const { profile, save } = read()
  const entries = overrides(profile)
  const current = orderedStars(targets, inherited, entries)
  if (current.has(id) === favorite) return current
  if (known.has(id) === favorite) return undefined

  recordOverride(entries, targets.get(id).key, favorite)
  save()
  return orderedStars(targets, inherited, entries)
}

function recordOverride(entries, key, favorite) {
  const index = entries.findIndex((entry) => entry.key === key)
  if (index === -1) {
    if (entries.length >= maxOverrides) throw new Error("Too many project stars")
    entries.push({ key, favorite })
    return
  }

  const [previous] = entries.splice(index, 1)
  entries.push({ ...previous, favorite })
}

function overrides(profile) {
  if (profile.stars === undefined) profile.stars = []
  const entries = profile.stars
  if (!Array.isArray(entries)) throw new Error("Invalid project stars")
  if (entries.length > maxOverrides) throw new Error("Too many project stars")
  if (!entries.every(validOverride)) throw new Error("Invalid project star")

  const keys = new Set(entries.map((entry) => entry.key))
  if (keys.size !== entries.length) throw new Error("Duplicate project star")
  return entries
}

function validOverride(entry) {
  return (
    isProfileRecord(entry) &&
    typeof entry.favorite === "boolean" &&
    typeof entry.key === "string" &&
    /^[0-9a-f]{64}$/.test(entry.key)
  )
}
