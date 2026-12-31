import { hash } from "node:crypto"

import { compareSyncTimestamps } from "../../packages/sync/src/entries.ts"
import { validId } from "./records.mjs"
import { validRepository } from "./repository-key.mjs"
import { display, unique } from "./workspaces.mjs"

const groupings = new Set(["flat", "project", "machine"])
const groupIdLength = 24

export function sidebarGrouping(info, preferences, roster) {
  const saved = preference(preferences, "sidebar.grouping")
  if (saved) return groupings.has(saved.value) ? saved.value : "flat"

  return multipleMachines(info, roster) ? "machine" : "flat"
}

export function sidebarProperties(preferences) {
  const legacy = preference(preferences, "sidebar.rowDetails")?.value
  const saved =
    Array.isArray(legacy) && legacy.every((item) => typeof item === "string")
      ? new Set(legacy)
      : undefined

  function shown(key) {
    const current = preference(preferences, "sidebar.rowDetail." + key)?.value
    if (typeof current === "boolean") return current
    if (key === "handle") {
      const worktree = preference(preferences, "sidebar.rowDetail.worktree")?.value
      if (typeof worktree === "boolean") return worktree
    }
    if (saved) return saved.has(key) || (key === "handle" && saved.has("worktree"))
    return key !== "branch"
  }
  return {
    pr: shown("pullRequest"),
    machine: shown("machine"),
    status: shown("status"),
    project: shown("project"),
    branch: shown("branch"),
    handle: shown("handle")
  }
}

export function assignProjectGroups(rows, info, navigation, preferences, choices = []) {
  const keys = new Map()
  if (!Array.isArray(rows) || !localServer(info) || !snapshot(navigation, info)) return keys

  const ranks = projectRanks(preferences)
  const projects = projectIndex(info.id, navigation.projects)
  const targets = new Map()
  for (const choice of choices) {
    const project = projects.get(choice?.id)
    if (!project || project.name !== choice.name || choice.unavailable) continue
    targets.set(project.group, targets.has(project.group) ? undefined : choice.id)
  }
  const workspaces = new Map(unique(navigation.workspaces).map((item) => [item.id, item]))

  for (const row of unique(rows)) {
    const workspace = workspaces.get(row.id)
    if (row.archived || !activeWorkspace(workspace, info.id)) continue

    const project = projects.get(workspace.projectId)
    if (!project || project.name !== row.project) continue

    row.project_group = project.group
    if (project.scratch) {
      row.no_project = true
      delete row.project_title
      delete row.group_project
    } else {
      delete row.no_project
      row.project_title = project.title
      const target = targets.get(project.group)
      if (target) row.group_project = target
      else delete row.group_project
    }
    const key = projectOrderKey(project, row.id)
    keys.set(row.id, key)
    const rank = ranks.get(key)
    if (rank !== undefined) row.project_rank = rank
    else delete row.project_rank
  }
  return keys
}

function preference(document, key) {
  if (document?.namespace !== "client-preferences" || !Array.isArray(document.entries))
    return undefined

  let latest
  for (const entry of document.entries) {
    if (entry?.key !== key || !validTimestamp(entry.timestamp)) continue
    if (entry.deleted !== undefined && typeof entry.deleted !== "boolean") continue
    if (!entry.deleted && entry.value === undefined) continue
    if (!latest || compareSyncTimestamps(entry.timestamp, latest.timestamp) > 0) latest = entry
  }
  if (latest?.deleted) return undefined
  return latest
}

function validTimestamp(stamp) {
  return (
    Number.isSafeInteger(stamp?.wallMs) &&
    stamp.wallMs >= 0 &&
    Number.isSafeInteger(stamp.counter) &&
    stamp.counter >= 0 &&
    validId(stamp.deviceId)
  )
}

function localServer(info) {
  return (
    validId(info?.id) &&
    (info.kind === undefined || info.kind === "local") &&
    (info.machineId === undefined || validId(info.machineId))
  )
}

function multipleMachines(info, roster) {
  if (!localServer(info) || !Array.isArray(roster?.machines)) return false

  const ids = new Set()
  let current = false
  let persistent = 0
  for (const machine of roster.machines) {
    if (!validMachine(machine)) return false
    const id = machine.id.toLowerCase()
    if (ids.has(id)) return false
    ids.add(id)

    if (machine.isCurrent !== (machine.id === info.id)) return false
    if (machine.isCurrent) {
      if (!machine.online || machine.ephemeral !== undefined) return false
      current = true
    }
    if (machine.ephemeral === undefined) persistent++
  }
  return current && persistent >= 2
}

function validMachine(machine) {
  if (!machineId(machine?.id) || !machineName(machine.name)) return false
  if (typeof machine.online !== "boolean" || typeof machine.isCurrent !== "boolean") return false
  for (const field of ["os", "lastSeen", "addedBy"]) {
    if (machine[field] !== undefined && typeof machine[field] !== "string") return false
  }

  const origin = machine.ephemeral
  if (origin === undefined) return true
  return validId(origin?.provider) && validId(origin.ownerDeviceId)
}

function machineId(id) {
  if (validId(id)) return true
  return typeof id === "string" && id.startsWith("cloud:") && validId(id.slice("cloud:".length))
}

function machineName(value) {
  return typeof value === "string" && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value)
}

function snapshot(navigation, info) {
  const cursor = navigation?.eventCursor
  return (
    Array.isArray(navigation?.projects) &&
    Array.isArray(navigation.workspaces) &&
    navigation.deleted === undefined &&
    (navigation.serverId === undefined || navigation.serverId === info.id) &&
    (navigation.machineId === undefined || navigation.machineId === info.machineId) &&
    (cursor === undefined || (Number.isSafeInteger(cursor) && cursor >= 0))
  )
}

function activeWorkspace(workspace, server) {
  return (
    workspace?.serverId === server &&
    workspace.isArchived === false &&
    workspace.archivedAt == null &&
    workspace.deletedAt == null &&
    millis(workspace.createdAt) !== undefined
  )
}

function projectRanks(preferences) {
  const order = preference(preferences, "sidebar.projectOrder")?.value
  const ranks = new Map()
  if (!Array.isArray(order) || !order.every((key) => typeof key === "string")) return ranks

  for (const [index, key] of order.entries()) {
    if (!ranks.has(key)) ranks.set(key, index + 1)
  }
  return ranks
}

function projectOrderKey(project, workspace) {
  return project.scratch ? "no-project:" + workspace.toUpperCase() : project.orderKey
}

function projectIndex(server, projects) {
  const members = projectMembers(server, projects)
  const index = new Map()
  for (const [key, group] of Map.groupBy(members, (member) => member.key)) {
    const primary = group.reduce(earlierMember)
    const identity = hash("sha256", key).slice(0, groupIdLength)
    for (const { id, name, scratch } of group) {
      index.set(id, {
        name,
        group: identity,
        title: primary.name,
        orderKey: primary.orderKey,
        scratch
      })
    }
  }
  return index
}

function projectMembers(server, projects) {
  const locations = localLocations(server, projects)
  const members = []
  for (const project of unique(projects)) {
    if (!localProject(project, server, locations)) continue
    const member = projectMember(project, server)
    if (member) members.push(member)
  }
  return members
}

function localLocations(server, projects) {
  const locations = projects.flatMap((project) => {
    if (!Array.isArray(project?.locations)) return []
    return project.locations
  })
  const distinct = new Set(unique(locations))
  const local = locations.filter((place) => place?.serverId === server)
  const paths = Map.groupBy(local, (place) => place.folderPath)
  function soleOwner(place) {
    if (!distinct.has(place)) return false
    if (place.folderPath === undefined) return true
    return typeof place.folderPath === "string" && paths.get(place.folderPath).length === 1
  }
  return new Set(unique(local, "projectId").filter(soleOwner))
}

function projectMember(project, server) {
  const name = projectName(project.name)
  const created = millis(project.createdAt)
  if (!name || created === undefined) return undefined

  const { id, repoKey } = project
  if (!project.isScratch && repoKey != null) {
    if (!validRepository(repoKey)) return undefined
    const key = "repo|" + repoKey
    return { id, name, created, key, orderKey: key }
  }

  const orderKey = id.toUpperCase()
  const key = "project|" + server + "|" + orderKey
  return { id, name, created, key, orderKey, scratch: project.isScratch === true }
}

const secret = /\bbearer\s+\S|(?:token|api[_-]?key|password|secret)["']?\s*[:=]/i
const identifier = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i

function projectName(value) {
  const name = display(value)
  if (/[\\/\p{Bidi_Control}]/u.test(name) || secret.test(name) || identifier.test(name)) return ""
  return name
}

function localProject(project, server, locations) {
  if (project.serverId !== undefined && project.serverId !== server) return false
  if (project.isBot !== undefined && project.isBot !== false) return false
  if (project.isScratch !== undefined && typeof project.isScratch !== "boolean") return false
  if (project.isArchived || project.archivedAt != null || project.deletedAt != null) return false
  if (project.isCloning || project.cloning) return false
  if (project.locations === undefined) return true
  if (!Array.isArray(project.locations)) return false

  const local = unique(project.locations, "serverId").find((place) => place.serverId === server)
  if (!locations.has(local) || local.projectId !== project.id) return false
  return local.deletedAt == null && local.retiredAt == null
}

function earlierMember(left, right) {
  if (left.created !== right.created) return left.created < right.created ? left : right
  return left.id.toUpperCase() < right.id.toUpperCase() ? left : right
}

const timestampLimit = 64
const timestamp =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

function millis(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return undefined
  const day = timestamp.exec(value)?.[1]
  if (!day) return undefined

  const time = Date.parse(value)
  if (!Number.isFinite(time) || !new Date(day).toISOString().startsWith(day)) return undefined
  return time
}
