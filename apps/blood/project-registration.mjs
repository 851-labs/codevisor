import { posix } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { localFolder } from "./launch-project.mjs"
import { localProjects } from "./project-choices.mjs"
import { validId } from "./records.mjs"
import { unique } from "./workspaces.mjs"

export function projectRegistration({ info, get, post, inspect }) {
  const server = { kind: info?.kind, id: info?.id, machineId: info?.machineId }
  const writable = [get, post, inspect].every((callback) => typeof callback === "function")
  let busy = false
  let attempt
  let cursor = 0

  async function register(selection) {
    if (!writable || busy) throw failure(attempt)
    busy = true
    try {
      const input = selectedFolder(selection)
      if (attempt?.conflict) throw failure()
      if (attempt && !isDeepStrictEqual(attempt.input, input)) throw failure()
      checkSelection(input)

      const navigation = await readNavigation()
      const project = owner(navigation, input.path)
      if (attempt || project) return confirm(input, navigation, project)

      await submit(input, navigation)
      const fresh = await readNavigation()
      return confirm(input, fresh, owner(fresh, input.path))
    } catch (error) {
      throw failure(attempt, error === unlisted)
    } finally {
      busy = false
    }
  }

  function checkMachine() {
    const local = server.kind === "local" && validId(server.id) && validId(server.machineId)
    if (!local) throw failure()
    const same =
      info.kind === server.kind && info.id === server.id && info.machineId === server.machineId
    if (!same) throw failure()
  }

  function checkSelection({ path, identity }) {
    checkMachine()
    if (!isDeepStrictEqual(inspect(path), identity)) throw failure()
    checkMachine()
  }

  async function readNavigation() {
    checkMachine()
    const navigation = await get("navigation")
    checkMachine()
    checkProjectSnapshot(server, navigation, cursor)
    cursor = navigation.eventCursor
    return navigation
  }

  async function submit(input, navigation) {
    const { path } = input
    if (navigation.checkouts.some((row) => row.path === path)) throw failure()
    const pending = newAttempt(input, navigation)
    checkSelection(input)
    attempt = pending

    let receipt
    try {
      receipt = await post("projects", { folderPath: path })
    } catch {
      return
    }

    try {
      const listing = { projects: [receipt], checkouts: [] }
      const project = owner(listing, path)
      const identity = registration(server, listing, project, path)
      if (!listed(server, listing, project)) throw failure()
      observe(attempt, identity)
    } catch {
      attempt.conflict = true
      throw failure()
    }
  }

  function confirm(input, navigation, project) {
    const identity = registration(server, navigation, project, input.path)
    if (attempt) observe(attempt, identity)
    if (attempt && navigation.eventCursor <= attempt.before) throw failure()
    checkCheckout(navigation, server, project.id, input.path)

    const visible = listed(server, navigation, project)
    const eligible = visible || listed(server, { ...navigation, projects: [project] }, project)
    if (!eligible) throw failure()
    checkSelection(input)
    if (!visible) throw unlisted
    return { navigation, project: project.id }
  }

  return { register }
}

export function registeredProjectAt(server, navigation, path, cursor) {
  const project = registeredFolderAt(server, navigation, path, cursor)
  if (project && !listed(server, navigation, project)) throw failure()
  return project
}

export function registeredFolderAt(server, navigation, path, cursor) {
  checkProjectSnapshot(server, navigation, cursor)
  const project = owner(navigation, path)
  if (!project) {
    if (navigation.checkouts.some((row) => row.path === path)) throw failure()
    return undefined
  }

  registration(server, navigation, project, path)
  checkCheckout(navigation, server, project.id, path)
  return project
}

function checkProjectSnapshot(server, navigation, cursor) {
  if (!ownedBy(navigation, server) || !currentSnapshot(navigation, cursor)) throw failure()
}

const unlisted = new Error("Project is outside the catalog")

function failure(attempt, isUnlisted = false) {
  const error = new Error("Could not verify project registration")
  if (attempt) error.pending = true
  if (isUnlisted) error.unlisted = true
  return error
}

function selectedFolder(selection) {
  if (!Object.isFrozen(selection)) throw failure()
  const { path, identity } = selection
  if (!canonicalPath(path) || !Array.isArray(identity)) throw failure()
  const parts = [...identity]
  if (parts.length !== 3 || !parts.every((part) => typeof part === "bigint")) throw failure()
  return { path, identity: parts }
}

function canonicalPath(path) {
  return (
    typeof path === "string" &&
    path.isWellFormed() &&
    posix.isAbsolute(path) &&
    posix.resolve(path) === path &&
    path !== "/" &&
    !/\p{Cc}/u.test(path)
  )
}

function ownedBy(row, server) {
  return (
    (row.serverId === undefined || row.serverId === server.id) &&
    (row.machineId === undefined || row.machineId === server.machineId)
  )
}

function currentSnapshot(navigation, cursor) {
  return (
    navigation.deleted === undefined &&
    Number.isSafeInteger(navigation.eventCursor) &&
    navigation.eventCursor >= cursor &&
    Array.isArray(navigation.sessions) &&
    Array.isArray(navigation.workspaces) &&
    (navigation.panes === undefined || Array.isArray(navigation.panes)) &&
    Array.isArray(navigation.checkouts) &&
    Array.isArray(navigation.projects)
  )
}

function distinct(rows) {
  return Array.isArray(rows) && unique(rows).length === rows.length
}

function owner({ projects, checkouts }, path) {
  if (!distinct(projects) || !distinct(checkouts)) throw failure()
  if (!checkouts.every((row) => validPath(row.path))) throw failure()
  const locations = projects.flatMap(projectLocations)
  if (!distinct(locations)) throw failure()

  const claims = locations.filter((location) => location.folderPath === path)
  if (claims.length > 1) throw failure()
  if (claims.length === 0) return undefined
  return projects.find((project) => project.id === claims[0].projectId)
}

function projectLocations(project) {
  if (!Array.isArray(project.locations)) throw failure()
  for (const location of project.locations) {
    if (location.projectId !== project.id || !validPath(location.folderPath)) throw failure()
  }
  return project.locations
}

function validPath(path) {
  return typeof path === "string" && path.length > 0
}

function checkCheckout({ checkouts }, server, id, path) {
  const claims = checkouts.filter((row) => row.path === path)
  if (!claims.length) return
  const [row] = claims
  const exact = row.serverId === server.id && row.projectId === id && ownedBy(row, server)
  const managed = row.worktreeId !== undefined || row.worktreeName !== undefined
  if (claims.length !== 1 || !exact || managed || unavailable(row)) throw failure()
}

function unavailable(row) {
  const removed = row.retiredAt != null || row.deletedAt != null || row.missing || row.isMissing
  return removed || row.hidden || row.isHidden || row.isArchived || row.archivedAt != null
}

function registration(server, navigation, project, path) {
  if (!project || unavailable(project) || !ownedBy(project, server)) throw failure()
  const folder = localFolder(navigation.projects, server.id, project.id, false)
  const location = project.locations.find((row) => row.id === folder.location)
  if (folder.path !== path || unavailable(location) || !ownedBy(location, server)) throw failure()
  return { ...folder, origin: project.origin, repoKey: project.repoKey }
}

function listed(server, navigation, project) {
  return localProjects(server, navigation).some((choice) => choice.id === project.id)
}

function newAttempt(input, { eventCursor, projects }) {
  const locations = projects.flatMap((project) => project.locations)
  return {
    input,
    before: eventCursor,
    projects: new Set(projects.map((row) => row.id.toLowerCase())),
    locations: new Set(locations.map((row) => row.id.toLowerCase()))
  }
}

function observe(attempt, identity) {
  if (attempt.projects.has(identity.project.toLowerCase())) throw failure()
  if (attempt.locations.has(identity.location.toLowerCase())) throw failure()
  if (attempt.identity && !isDeepStrictEqual(attempt.identity, identity)) throw failure()
  attempt.identity = identity
}
