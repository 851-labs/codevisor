import { homedir } from "node:os"
import { resolve } from "node:path/posix"
import { isDeepStrictEqual } from "node:util"

import { worktreesRoot } from "../../packages/db/src/paths.ts"
import { localProjectGroups } from "./project-choices.mjs"
import { timestamp, validId } from "./records.mjs"
import { safeProjectPath, settingsProjects } from "./settings-projects.mjs"
import { unique } from "./workspaces.mjs"

const changed = "Could not verify the project. Refresh Projects to check its current state."
const confirmLimit = 2048
const keepFolders = { title: "Delete Project", query: "", effect: "Keep the project folders." }
const removeFolders = {
  title: "Delete Project and Files",
  query: "?deleteFiles=true",
  effect: "Also delete the project folders and ALL files inside, including uncommitted changes."
}

export async function deleteProjectPanel({ get, info, write, project }) {
  ensure(validId(project))
  const reader = navigationReader(get, info)
  const listing = await reader.read()
  const group = selectedGroup(info, listing, project)
  const targets = group.members.toSorted(memberOrder)
  const ids = targets.map((member) => member.id)
  const scope = { info, ids, repoKey: group.primary.repoKey, targets }
  const original = inspect(scope, listing, ids, group)
  checkLinks(listing, original.impact, new Set())
  const execute = deletion({ scope, impact: original.impact, reader, write })

  return projectPage(group.choice.name, original, targets, typeof write === "function", execute)
}

function ensure(condition) {
  if (!condition) throw new Error(changed)
}

function ownedBy(info, row) {
  return (
    (row.serverId === undefined || row.serverId === info.id) &&
    (row.machineId === undefined || row.machineId === info.machineId)
  )
}

function navigationReader(get, info) {
  const { id, machineId } = info ?? {}
  let cursor = 0

  function checkOwner() {
    ensure(info?.kind === "local" && validId(id) && validId(machineId))
    ensure(info.id === id && info.machineId === machineId)
  }

  async function read(afterDelete = false) {
    checkOwner()
    const listing = structuredClone(await get("navigation"))
    checkOwner()
    ensure(listing && ownedBy(info, listing) && listing.deleted === undefined)
    ensure(Number.isSafeInteger(listing.eventCursor) && listing.eventCursor >= cursor)
    if (afterDelete) ensure(listing.eventCursor > cursor)
    cursor = listing.eventCursor

    const tables = ["projects", "workspaces", "sessions", "checkouts", "panes"]
    for (const key of tables) distinct(listing[key])
    distinct(listing.projects.flatMap(locations))
    return listing
  }

  return { read, checkOwner }
}

function distinct(rows) {
  ensure(Array.isArray(rows) && unique(rows).length === rows.length)
}

function locations(project) {
  ensure(Array.isArray(project.locations))
  for (const location of project.locations) ensure(location?.projectId === project.id)
  return project.locations
}

function selectedGroup(info, listing, id) {
  const group = localProjectGroups(info, listing).find(({ choice }) => choice.id === id)
  ensure(group)
  const verify = settingsProjects(info, listing, [group.choice])
  const [row] = verify(listing)
  ensure(row?.id === id && row.locations.length === group.members.length)
  return group
}

function memberOrder(left, right) {
  if (left.created !== right.created) return left.created - right.created
  return left.id.toUpperCase() < right.id.toUpperCase() ? -1 : 1
}

function inspect(scope, listing, remaining, initial) {
  const { info, ids, repoKey, targets } = scope
  const expected = new Set(remaining)
  const reserved = new Set(ids.map((id) => id.toLowerCase()))
  for (const project of listing.projects) {
    const sameRepo = repoKey && project.repoKey?.trim().toLowerCase() === repoKey
    if (sameRepo || reserved.has(project.id.toLowerCase())) ensure(expected.has(project.id))
  }

  if (remaining.length) {
    const group = initial ?? selectedGroup(info, listing, remaining[0])
    const current = group.members.toSorted(memberOrder)
    ensure(
      isDeepStrictEqual(
        current,
        targets.filter((target) => expected.has(target.id))
      )
    )
    for (const member of current) checkMember(member)
  }

  const impact = affectedRows(info, listing, reserved)
  const files = checkPaths(targets, listing, expected)
  return { impact, files }
}

function checkMember({ project, location, checkout, name }) {
  ensure(project.locations.length === 1 && project.name === name)
  ensure(safeProjectPath("/" + name) && !managedFolder(location.folderPath))
  ensure(location.isGitRepository === undefined || typeof location.isGitRepository === "boolean")
  ensure(available(project) && available(location))
  if (!checkout) return
  ensure(available(checkout))
  ensure(checkout.worktreeId == null && checkout.worktreeName == null)
}

function visible(row) {
  const flags = ["isBot", "isScratch", "hidden", "isHidden", "isDeleted", "deleted"]
  return flags.every((key) => row[key] === undefined || row[key] === false)
}

function available(row) {
  return (
    visible(row) &&
    !row.missing &&
    !row.isMissing &&
    !row.disabled &&
    !row.blocked &&
    row.enabled !== false &&
    !row.isArchived &&
    row.archivedAt == null &&
    row.retiredAt == null &&
    row.deletedAt == null
  )
}

function affectedRows(info, listing, reserved) {
  const projects = new Set(listing.projects.map((project) => project.id))
  const impact = new Map()
  const workspaces = new Map()
  for (const table of ["workspaces", "sessions", "checkouts"]) {
    for (const row of listing[table]) {
      ensure(validId(row.projectId))
      if (!reserved.has(row.projectId.toLowerCase())) continue
      ensure(projects.has(row.projectId) && row.serverId === info.id)
      if (table === "workspaces") workspaces.set(row.id, row.projectId)
      include(impact, info, table, row, row.projectId)
    }
  }

  for (const pane of listing.panes) {
    if (!workspaces.has(pane.workspaceId)) continue
    ensure(pane.resourceServerId == null || pane.resourceServerId === info.id)
    include(impact, info, "panes", pane, workspaces.get(pane.workspaceId))
  }
  return impact
}

function include(impact, info, table, row, owner) {
  ensure(ownedBy(info, row) && timestamp(row.createdAt))
  ensure(visible(row))
  impact.set(table + "/" + row.id.toLowerCase(), { table, owner, row })
}

function checkLinks(listing, impact, removed) {
  function link(owner, table, id) {
    if (id == null) return
    ensure(validId(id))
    const key = table + "/" + id.toLowerCase()
    ensure(!removed.has(key))
    const target = impact.get(key)
    if (owner || target) ensure(target?.owner === owner && target.row.id === id)
  }

  for (const row of listing.sessions) {
    const owner = impact.get("sessions/" + row.id.toLowerCase())?.owner
    link(owner, "workspaces", row.workspaceId)
    link(owner, "checkouts", row.checkoutId)
  }
  for (const row of listing.workspaces) {
    const owner = impact.get("workspaces/" + row.id.toLowerCase())?.owner
    link(owner, "sessions", row.mainSessionId)
    link(owner, "checkouts", row.defaultCheckoutId)
  }
  for (const pane of listing.panes) {
    const owner = impact.get("panes/" + pane.id.toLowerCase())?.owner
    link(owner, "workspaces", pane.workspaceId)
    link(owner, "checkouts", pane.checkoutId)
    if (pane.resourceKind === "session") link(owner, "sessions", pane.resourceId)
  }
}

function pathKey(path) {
  ensure(typeof path === "string" && path.startsWith("/"))
  return resolve(path).normalize("NFD").toLowerCase()
}

function contains(parent, child) {
  return parent === child || child.startsWith(parent + "/")
}

function managedFolder(path) {
  const key = pathKey(path)
  if (/\/(bots|workspaces)\.noindex(\/|$)/.test(key)) return true
  if (/\/codevisor\/(bots|workspaces)(\/|$)/.test(key)) return true
  const root = pathKey(worktreesRoot())
  return ["bots", "workspaces"].some((name) => contains(root + "/" + name, key))
}

const systemRoot = /^(applications|bin|cores|dev|etc|library|opt|private|root|sbin|system|usr|var)$/
const personal = /^(desktop|documents|downloads|movies|music|pictures|public|codevisor)$/

function protectedFolder(parts) {
  const [root, , folder, child] = parts
  if (parts.length < 2 || systemRoot.test(root)) return true
  if (root === "volumes" && parts.length === 2) return true
  if (root !== "users" && root !== "home") return false
  if (!folder || folder === "library" || folder === "applications") return true
  if (personal.test(folder) && !child) return true
  return folder === "codevisor" && child === "repos" && parts.length === 4
}

function deletable(path) {
  const key = pathKey(path)
  const parts = key.slice(1).split("/")
  if (protectedFolder(parts)) return false
  if (parts.some((part) => part.startsWith(".") || part.endsWith(".noindex"))) return false

  const root = pathKey(worktreesRoot())
  if (contains(root, key) && !contains(root + "/repos", key)) return false
  return ![pathKey(homedir()), root, root + "/repos"].some((folder) => contains(key, folder))
}

function foreignDirectory(listing, id, key) {
  function conflict(row, directory) {
    if (row.projectId === id || directory == null) return false
    return contains(key, pathKey(directory))
  }

  return (
    listing.sessions.some((row) => conflict(row, row.cwd)) ||
    listing.workspaces.some((row) => conflict(row, row.rootDirectory))
  )
}

function checkPaths(targets, listing, expected) {
  const places = listing.projects.flatMap((project) => project.locations)
  let files = true
  for (const { id, folder, checkout } of targets) {
    const key = pathKey(folder.path)
    if (!deletable(folder.path) || foreignDirectory(listing, id, key)) files = false
    for (const place of places) {
      if (place.id === folder.location && expected.has(id) && place.projectId === id) continue
      ensure(place.id.toLowerCase() !== folder.location.toLowerCase())
      const other = pathKey(place.folderPath)
      ensure(other !== key)
      if (contains(key, other) || contains(other, key)) files = false
    }
    for (const row of listing.checkouts) {
      if (row.id === checkout?.id && expected.has(id)) continue
      const other = pathKey(row.path)
      ensure(other !== key)
      if (contains(key, other) || contains(other, key)) files = false
    }
  }
  return files
}

function projectPage(projectName, { impact, files }, targets, editable, execute) {
  const rows = targets.map(({ name, folder }) => ({ title: name, detail: folder.path }))
  const groups = [{ title: "Local project folders", rows }]
  const title = "Delete Project"
  if (!editable)
    return { title, groups, note: "Read-only. Open an interactive connection to delete." }

  const summary = consequences(impact)
  const paths = rows.map((row) => JSON.stringify(row.detail)).join(", ")
  const count = quantity(rows.length, "local location")
  const scope = `“${projectName}” on this Mac (${count}) — ${paths}`
  const options = files ? [keepFolders, removeFolders] : [keepFolders]
  const actions = options.map((option) => ({
    title: option.title,
    destructive: true,
    confirm: `${option.title} for ${scope}? ${summary} ${option.effect} This cannot be undone.`,
    change: () => execute(option)
  }))
  ensure(actions.every(({ confirm }) => confirm.length <= confirmLimit))
  const note = files ? summary : summary + " File deletion is unavailable for these locations."
  const workspaces = [...impact.values()]
    .filter(({ table }) => table === "workspaces")
    .map(({ row }) => row.id)
  ensure(workspaces.every(validId))
  return { title, groups, note, actions, workspaces }
}

function quantity(count, noun) {
  return count === 1 ? "1 " + noun : count + " " + noun + "s"
}

function consequences(impact) {
  const rows = [...impact.values()]
  const count = (table) => rows.filter((item) => item.table === table).length
  const workspaces = quantity(count("workspaces"), "workspace")
  const chats = quantity(count("sessions"), "chat")
  const worktrees = rows.filter(({ table, row }) => {
    return table === "checkouts" && (row.worktreeId != null || row.worktreeName != null)
  })
  const known = quantity(worktrees.length, "recorded worktree checkout")
  return (
    "Permanently remove the project from Codevisor at every listed location. " +
    `Delete ${workspaces} and ${chats}, including archived data. ` +
    "Discard all project worktrees, their uncommitted changes and archived snapshots. " +
    `Codevisor shows ${known}.`
  )
}

function verifyImpact(listing, original, current, remaining) {
  const expected = new Map()
  const removed = new Set()
  for (const [key, item] of original) {
    if (remaining.includes(item.owner)) expected.set(key, item)
    else removed.add(key)
  }
  ensure(isDeepStrictEqual(current, expected))
  checkLinks(listing, current, removed)
  for (const table of ["workspaces", "sessions", "checkouts", "panes"]) {
    for (const row of listing[table]) ensure(!removed.has(table + "/" + row.id.toLowerCase()))
  }
}

function deletion({ scope, impact, reader, write }) {
  let used = false
  return async (option) => {
    ensure(!used)
    used = true
    const remaining = [...scope.ids]

    async function verify(afterDelete) {
      const listing = await reader.read(afterDelete)
      const current = inspect(scope, listing, remaining)
      if (option === removeFolders) ensure(current.files)
      verifyImpact(listing, impact, current.impact, remaining)
    }

    while (remaining.length) {
      await verify(false)
      reader.checkOwner()
      const path = "projects/" + remaining[0] + option.query
      const receipt = await write("DELETE", path, undefined, 204)
      ensure(receipt === undefined)
      remaining.shift()
      await verify(true)
    }

    reader.checkOwner()
    return { title: "Project Deleted", note: "Removed from Codevisor.", deletedProjects: scope.ids }
  }
}
