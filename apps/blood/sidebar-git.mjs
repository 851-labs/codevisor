import { isAbsolute, normalize } from "node:path"

import { localCheckout } from "./documents.mjs"
import { validId } from "./records.mjs"

const states = new Set(["open", "closed", "merged"])
const checkStates = new Set(["passing", "failing", "pending", "none"])
const invalidBranch = /[\s\p{Cc}\p{Cs}\p{Cf}\\:~]|(?:^|[=("'])\/|\/$|\/\/|(?:^|\/)\.\.?(?:\/|$)/u
const privateMarkup = /<\/?codevisor-|\]\(|:\/\//i
const secret = /\bbearer\s+\S|(?:token|api[_-]?key|password)["']?\s*[:=]/i
const identifier = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi

export function sidebarGit(info, navigation, { unique, display }) {
  const projects = localProjects(info, navigation, unique)

  function owner(workspace) {
    const project = projects.get(workspace.projectId)
    if (!project || !current(info, workspace)) return undefined
    if (workspace.serverId !== info.id) return undefined
    if (!workspace.isArchived && workspace.archivedAt != null) return undefined
    const root = workspace.rootDirectory
    if (root !== undefined && !directory(root)) return undefined
    if (workspace.defaultCheckoutId === undefined) return project

    const checkout = defaultCheckout(info, workspace, navigation.checkouts)
    if (!checkout) return undefined
    return { ...project, checkout }
  }

  return {
    identity: (workspace) => identity(workspace, owner(workspace)),
    fields: (workspace) => fields(workspace, owner(workspace), display)
  }
}

export function gitHead(git) {
  const branch = git?.branch
  if (typeof branch === "string" && !invalidBranch.test(branch)) {
    const name = redactedLabel(branch)
    if (name) return name
  }
  const hash = git?.detachedHead
  if (typeof hash !== "string" || !/^[a-f0-9]{4,64}$/i.test(hash)) return ""
  return hash + " (detached)"
}

export function redactedLabel(value) {
  if (privateMarkup.test(value) || secret.test(value)) return ""
  return value.replace(identifier, "…")
}

function identity(workspace, source) {
  if (!source || workspace.isArchived !== false) return undefined
  const { project, location, checkout } = source
  return JSON.stringify([
    project.createdAt,
    location.id,
    location.createdAt,
    location.folderPath,
    workspace.rootDirectory,
    checkout?.id,
    checkout?.createdAt,
    checkout?.worktreeId,
    checkout?.worktreeName
  ])
}

function fields(workspace, source, display) {
  if (!source) return {}
  const fallback = workspace.isArchived ? undefined : source.checkout?.git
  const git = workspace.git ?? fallback
  if (!record(git)) return {}

  const branch = display(gitHead(git))
  const request = pullRequest(git.pullRequest)
  const result = {}
  if (branch) result.branch = branch
  if (request) result.pull_request = request
  return result
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function pullRequest(value) {
  if (!record(value)) return undefined
  const { number, state, isDraft = false, checks } = value
  if (!Number.isSafeInteger(number) || number <= 0) return undefined
  if (!states.has(state) || typeof isDraft !== "boolean") return undefined
  if (checks != null && typeof checks !== "string") return undefined
  if (value.title !== undefined && typeof value.title !== "string") return undefined
  if (value.url !== undefined && typeof value.url !== "string") return undefined
  return { number, state, draft: isDraft, checks: checkStates.has(checks) ? checks : "none" }
}

function localProjects(info, navigation, unique) {
  const projects = new Map()
  if (!localSnapshot(info, navigation)) return projects

  for (const project of unique(navigation.projects)) {
    const location = localLocation(info, project, unique)
    if (location) projects.set(project.id, { project, location })
  }
  return projects
}

function localSnapshot(info, navigation) {
  if (!validId(info.id) || !local(info, navigation)) return false
  if (info.kind !== undefined && info.kind !== "local") return false
  if (info.machineId !== undefined && !validId(info.machineId)) return false
  if (navigation.deleted !== undefined || !Array.isArray(navigation.projects)) return false
  return Number.isSafeInteger(navigation.eventCursor) && navigation.eventCursor >= 0
}

function local(info, row) {
  return (
    (row.serverId === undefined || row.serverId === info.id) &&
    (row.machineId === undefined || row.machineId === info.machineId)
  )
}

function current(info, row) {
  return (
    local(info, row) &&
    stamp(row.createdAt) &&
    row.retiredAt == null &&
    row.deletedAt == null &&
    !row.deleted &&
    !row.isDeleted &&
    !row.disabled &&
    !row.blocked &&
    row.enabled !== false &&
    row.isActive !== false
  )
}

function stamp(value) {
  return typeof value === "string" && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value)
}

function directory(path) {
  if (!stamp(path) || !isAbsolute(path)) return false
  return path === path.trim() && !path.endsWith("/") && normalize(path) === path
}

function active(info, row) {
  return current(info, row) && !row.isArchived && row.archivedAt == null
}

function localLocation(info, project, unique) {
  if (!active(info, project) || project.isBot || project.isScratch) return undefined
  if (!Array.isArray(project.locations)) return undefined
  const locations = unique(project.locations, "serverId")
  const location = locations.find((row) => row.serverId === info.id)
  if (location?.projectId !== project.id || !active(info, location)) return undefined
  if (!validId(location.id) || !directory(location.folderPath)) return undefined
  if (location.isGitRepository !== undefined && location.isGitRepository !== true) return undefined
  return location
}

function defaultCheckout(info, workspace, checkouts) {
  if (!Array.isArray(checkouts)) return undefined
  const checkout = localCheckout(workspace, checkouts, workspace.defaultCheckoutId)
  if (!checkout || !active(info, checkout)) return undefined
  if (checkout.path !== workspace.rootDirectory) return undefined
  if (checkout.worktreeId !== undefined && !validId(checkout.worktreeId)) return undefined
  if (checkout.worktreeName !== undefined && !stamp(checkout.worktreeName)) return undefined
  if (checkouts.some((row) => conflicts(row, checkout))) return undefined
  return checkout
}

function conflicts(row, checkout) {
  if (row === checkout || row?.retiredAt != null) return false
  if (!sameId(row?.serverId, checkout.serverId)) return false
  if (row.path === checkout.path || sameId(row.worktreeId, checkout.worktreeId)) return true
  return (
    checkout.worktreeName != null &&
    sameId(row.projectId, checkout.projectId) &&
    row.worktreeName === checkout.worktreeName
  )
}

function sameId(value, id) {
  return validId(value) && validId(id) && value.toLowerCase() === id.toLowerCase()
}
