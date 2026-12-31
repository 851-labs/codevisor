import { validId } from "./records.mjs"
import { relayProfile } from "./remote-checkout.mjs"
import { display, projectNavigation, unique } from "./workspaces.mjs"

const route = "@rename"
const prefix = route + ":"
const maxRequestLength = 4096
const maxStampLength = 128

export function workspaceRename({
  info,
  navigation,
  view,
  get,
  patch,
  writeName,
  verify,
  refresh
}) {
  const writable =
    (typeof patch === "function" || typeof writeName === "function") && typeof get === "function"
  const targets = new Map()
  stage(view.workspaces, navigation)()

  function stage(rows, listing) {
    const available = candidates(info, listing)
    const offered = new Map()
    for (const row of unique(rows)) {
      const target = available.get(row.id)
      if (!target || row.name !== target.workspace.name || row.project !== target.projectName)
        continue
      const key = row.id.toLowerCase()
      const previous = targets.get(key)
      if (previous && !sameTarget(previous, target)) continue
      offered.set(key, identity(target))
      row.rename = true
    }
    return () => {
      for (const [key, target] of offered) targets.set(key, target)
    }
  }

  function register(row, listing) {
    if (validId(row?.id)) stage([row], listing)()
  }

  async function save(expected, { id, before, name }) {
    let owner = expected
    function inspect(listing) {
      const target = candidates(info, listing).get(id)
      if (!sameTarget(owner, target) || (verify && !verify(id, listing))) return undefined
      owner = identity(target)
      return target.workspace
    }

    const current = inspect(await get("navigation"))
    if (!current) return false
    const currentName = confirmed(current, name)
    if (!currentName && current.name !== before) return false

    try {
      if (currentName) return true
      if (!writeName) {
        const saved = await patch(id, name)
        return sameWorkspace(expected, saved) && confirmed(saved, name)
      }
      const saved = await writeName(id, name, (fresh) => inspect(fresh)?.name === before)
      if (!sameWorkspace(expected, saved) || !confirmed(saved, name)) return false
      const persisted = inspect(await get("navigation"))
      return !!persisted && confirmed(persisted, name)
    } finally {
      await refresh?.(id)
    }
  }

  let busy = false
  async function change(raw) {
    const rejected = { route, ok: false }
    if (busy || !writable) return rejected

    busy = true
    try {
      const request = parseRequest(raw)
      if (!request) return rejected

      const { id, name } = request
      const expected = targets.get(id.toLowerCase())
      if (expected?.id !== id) return rejected
      if (!(await save(expected, request))) return rejected

      return { route, ok: true, key: id, name, main_session_id: expected.mainSessionId ?? "" }
    } catch {
      return rejected
    } finally {
      busy = false
    }
  }

  return { register, change, stage }
}

export function workspaceNameChange(method, path, body) {
  return (
    method === "PATCH" &&
    /^workspaces\/[a-z0-9_-]{1,128}$/i.test(path) &&
    body?.hasCustomName === true &&
    exactName(body.name) &&
    Object.keys(body).length === 2
  )
}

function parseRequest(raw) {
  const validRoute =
    typeof raw === "string" && raw.startsWith(prefix) && raw.length <= maxRequestLength
  if (!validRoute) return undefined

  const payload = raw.slice(prefix.length)
  const body = JSON.parse(payload)
  if (!validFields(body)) return undefined
  if (JSON.stringify(body) !== payload) return undefined

  const name = body.name.trim()
  if (!exactName(name)) return undefined
  if (name === body.before) return undefined
  return { id: body.id, before: body.before, name }
}

function validFields(body) {
  return (
    validId(body?.id) &&
    Object.keys(body).length === 3 &&
    exactName(body.before) &&
    typeof body.name === "string" &&
    !/\p{Cc}/u.test(body.name)
  )
}

function exactName(value) {
  return typeof value === "string" && value.length > 0 && display(value) === value
}

function candidates(info, listing) {
  const available = new Map()
  if (!localServer(info) || !snapshot(listing)) return available

  const { projects, workspaces, sessions = [] } = listing
  const visible = projectNavigation(info, { projects, workspaces }).workspaces
  const byProject = indexed(projects)
  const byWorkspace = indexed(workspaces)
  const mains = new Set(unique(workspaces, "mainSessionId"))
  const chats = sessionIndex(sessions)
  for (const row of visible) {
    const workspace = byWorkspace.get(row.id)
    const project = byProject.get(workspace.projectId)
    if (!localProject(project, info.id)) continue
    if (!activeWorkspace(workspace)) continue
    if (!exactName(workspace.name)) continue
    if (!consistentMain(workspace, mains, chats)) continue

    available.set(row.id, {
      workspace,
      projectName: row.project,
      projectCreated: project.createdAt,
      machineId: info.machineId,
      cursor: listing.eventCursor
    })
  }
  return available
}

function indexed(rows) {
  return new Map(unique(rows).map((row) => [row.id, row]))
}

function localServer(info) {
  return (
    validId(info?.id) &&
    (info.kind === undefined ||
      info.kind === "local" ||
      (info.kind === "remote" && relayProfile(info))) &&
    (info.machineId === undefined || validId(info.machineId))
  )
}

function snapshot(listing) {
  const cursor = listing?.eventCursor
  return (
    Array.isArray(listing?.projects) &&
    Array.isArray(listing.workspaces) &&
    (listing.sessions === undefined || Array.isArray(listing.sessions)) &&
    listing.deleted === undefined &&
    (cursor === undefined || (Number.isSafeInteger(cursor) && cursor >= 0))
  )
}

function stamp(value) {
  return exactName(value) && value.length <= maxStampLength
}

function unarchived(row) {
  return (row.isArchived === undefined || row.isArchived === false) && row.archivedAt == null
}

function localProject(project, server) {
  if (!stamp(project.createdAt)) return false
  if (!unarchived(project)) return false
  if (project.isBot !== undefined && project.isBot !== false) return false
  if (project.serverId !== undefined && project.serverId !== server) return false
  if (project.locations === undefined) return true
  if (!Array.isArray(project.locations)) return false

  const local = unique(project.locations, "serverId").find((place) => place.serverId === server)
  return local?.projectId === project.id
}

function activeWorkspace(workspace) {
  return (
    workspace.isArchived === false &&
    workspace.archivedAt == null &&
    stamp(workspace.createdAt) &&
    (workspace.hasCustomName === undefined || typeof workspace.hasCustomName === "boolean") &&
    (workspace.mainSessionId == null || validId(workspace.mainSessionId))
  )
}

function sessionIndex(sessions) {
  const chats = new Map()
  for (const session of sessions) {
    if (!validId(session?.id)) continue
    const key = session.id.toLowerCase()
    chats.set(key, chats.has(key) ? null : session)
  }
  return chats
}

function consistentMain(workspace, mains, chats) {
  const id = workspace.mainSessionId
  if (id == null) return true
  if (!mains.has(workspace)) return false
  const chat = chats.get(id.toLowerCase())
  if (chat === undefined) return true
  return (
    chat?.id === id &&
    unarchived(chat) &&
    (chat.serverId === undefined || chat.serverId === workspace.serverId) &&
    (chat.projectId === undefined || chat.projectId === workspace.projectId) &&
    (chat.workspaceId === undefined || chat.workspaceId === workspace.id)
  )
}

function identity({ workspace, projectCreated, machineId, cursor }) {
  const { id, serverId, projectId, createdAt, mainSessionId } = workspace
  return { id, serverId, projectId, createdAt, mainSessionId, projectCreated, machineId, cursor }
}

function sameTarget(expected, current) {
  return (
    current !== undefined &&
    current.machineId === expected.machineId &&
    current.projectCreated === expected.projectCreated &&
    (expected.cursor === undefined || current.cursor >= expected.cursor) &&
    sameWorkspace(expected, current.workspace)
  )
}

function sameWorkspace(expected, workspace) {
  return (
    workspace?.id === expected.id &&
    workspace.serverId === expected.serverId &&
    workspace.projectId === expected.projectId &&
    workspace.createdAt === expected.createdAt &&
    (workspace.mainSessionId ?? "") === (expected.mainSessionId ?? "") &&
    activeWorkspace(workspace)
  )
}

function confirmed(workspace, name) {
  return workspace.name === name && workspace.hasCustomName === true
}
