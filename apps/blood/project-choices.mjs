import { launchFolder } from "./launch-project.mjs"
import { validId } from "./records.mjs"
import { validRepository } from "./repository-key.mjs"
import { display, unique } from "./workspaces.mjs"

export function localProjects(info, navigation) {
  return localProjectGroups(info, navigation).map((group) => group.choice)
}

export function localProjectGroups(info, navigation) {
  if (!localMachine(info)) return []

  return machineProjectGroups(info.id, navigation)
}

export function machineProjectGroups(id, navigation, sandbox) {
  if (!validId(id) || !snapshot(navigation)) return []
  const index = projectIndex(id, navigation)
  const projects = []
  for (const project of unique(navigation.projects)) {
    const member = localMember(project, index, sandbox)
    if (member) projects.push(member)
  }

  const ordered = projects.toSorted(recentFirst)
  const groups = Map.groupBy(ordered, (member) => member.repoKey ?? member)
  return [...groups.values()].map(groupDetails)
}

function localMachine(info) {
  return info?.kind === "local" && validId(info.id) && validId(info.machineId)
}

function snapshot(navigation) {
  return (
    Array.isArray(navigation?.projects) &&
    navigation.deleted === undefined &&
    (navigation.sessions === undefined || Array.isArray(navigation.sessions)) &&
    (navigation.workspaces === undefined || Array.isArray(navigation.workspaces)) &&
    (navigation.checkouts === undefined || Array.isArray(navigation.checkouts))
  )
}

function projectIndex(server, { projects, sessions = [], workspaces = [], checkouts = [] }) {
  const locations = projects.flatMap((project) => {
    if (!Array.isArray(project?.locations)) return []
    return project.locations
  })
  const local = locations.filter((location) => location?.serverId === server)
  const localSessions = unique(sessions).filter((session) => session.serverId === server)

  return {
    server,
    withSessions: new Set(localSessions.map((session) => session.projectId)),
    latest: workspaceDates(server, workspaces),
    soleLocations: new Set(unique(local, "projectId")),
    locations: currentPaths(server, locations, "folderPath"),
    checkouts: currentPaths(server, checkouts, "path")
  }
}

function currentPaths(server, rows, field) {
  const serverKey = server.toLowerCase()
  const distinct = new Set(unique(rows))
  const paths = new Map()
  for (const row of rows) {
    const path = row?.[field]
    if (typeof path !== "string" || row.retiredAt != null) continue
    const foreign = validId(row.serverId) && row.serverId.toLowerCase() !== serverKey
    if (foreign) continue

    const unambiguous = row.serverId === server && distinct.has(row) && !paths.has(path)
    paths.set(path, unambiguous ? row : null)
  }
  return paths
}

function workspaceDates(server, workspaces) {
  const latest = new Map()
  for (const workspace of unique(workspaces)) {
    if (workspace.serverId !== server || !validId(workspace.projectId)) continue
    const created = millis(workspace.createdAt)
    if (created === undefined) continue

    const previous = latest.get(workspace.projectId) ?? -Infinity
    if (created > previous) latest.set(workspace.projectId, created)
  }
  return latest
}

function localMember(project, index, sandbox) {
  if (
    !activeProject(project, index) ||
    (project.repoKey != null && !validRepository(project.repoKey))
  )
    return undefined
  const name = projectName(project.name)
  const created = millis(project.createdAt)
  if (!name || created === undefined) return undefined

  const registration = localRegistration(project, index, sandbox)
  if (!registration) return undefined

  const git = registration.location.isGitRepository === true
  return {
    project,
    ...registration,
    id: project.id,
    name,
    created,
    latest: index.latest.get(project.id) ?? -Infinity,
    repoKey: project.repoKey,
    git,
    worktree: git && project.defaultRunLocation === "newWorktree"
  }
}

function activeProject(project, index) {
  if (project.serverId !== undefined && project.serverId !== index.server) return false
  if (project.isCloning || project.cloning || project.deletedAt != null) return false
  if (project.origin === "imported") return index.withSessions.has(project.id)
  return project.origin === "codevisor" || project.origin === "herdman"
}

function localRegistration(project, index, sandbox) {
  let folder
  try {
    folder = launchFolder([project], index.server, project.id, sandbox)
  } catch {
    return undefined
  }

  const location = index.locations.get(folder.path)
  if (!index.soleLocations.has(location)) return undefined
  if (location.id !== folder.location || location.deletedAt != null) return undefined
  if (millis(folder.registered) === undefined || !folder.path.isWellFormed()) return undefined

  const checkout = index.checkouts.get(folder.path)
  if (checkout !== undefined && checkout?.projectId !== project.id) return undefined
  return { folder, location, checkout }
}

const secret = /\bbearer\s+\S|(?:token|api[_-]?key|password|secret)["']?\s*[:=]/i
const identifier = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i

function projectName(value) {
  const name = display(value)
  if (/[\\/\p{Bidi_Control}]/u.test(name) || secret.test(name) || identifier.test(name)) return ""
  return name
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

function recentFirst(left, right) {
  if (left.latest !== right.latest) return right.latest - left.latest
  return right.created - left.created
}

function earlierMember(left, right) {
  if (left.created !== right.created) return left.created < right.created ? left : right
  return left.id.toUpperCase() < right.id.toUpperCase() ? left : right
}

function groupDetails(members) {
  const primary = members.reduce(earlierMember)
  const { id, name, git, worktree } = primary
  const choice = { id, name, git, locations: members.length, worktree }
  return { choice, primary, members }
}

function sandboxId(id) {
  return typeof id === "string" && /^[a-z0-9._-]+$/i.test(id) && id !== "." && id !== ".."
}

export function hasSandboxChoices(listing) {
  if (!Array.isArray(listing?.profiles) || !listing.profiles.length) return false
  const seen = new Set()
  return listing.profiles.every((profile) => {
    if (
      !sandboxId(profile?.id) ||
      !sandboxId(profile.provider) ||
      typeof profile.name !== "string" ||
      !profile.name.trim() ||
      /\p{Cc}/u.test(profile.name)
    )
      return false
    const id = profile.id.toLowerCase()
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}
