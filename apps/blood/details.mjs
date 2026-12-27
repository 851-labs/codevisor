import { posix, win32 } from "node:path"

import { validId } from "./records.mjs"
import { display, unique } from "./workspaces.mjs"

const sizeTimeoutMs = 2_000

export async function workspaceDetails(get, owner, listing) {
  const details = projectDetails(owner, listing)
  const size = await workspaceSize(get, owner.workspace)
  return { ...details, size }
}

export function projectDetails(owner, listing) {
  if (!activeOwner(owner) || !snapshot(listing)) unavailable()

  const project = localProject(owner, listing.projects)
  const workspace = localWorkspace(owner, listing.workspaces)
  const checkout = selectedCheckout(owner, workspace, listing.checkouts)
  const session = selectedSession(owner, listing, workspace, checkout)
  if (project.isBot && workspace.mainSessionId !== session?.id) unavailable()

  return {
    project: label(project.name),
    branch: head(selectedGit(owner, workspace, checkout)),
    worktree: label(checkout?.worktreeName ?? session?.worktreeName)
  }
}

function unavailable() {
  throw new Error("Workspace details no longer available")
}

function activeOwner(owner) {
  if (!owner || !active(owner)) return false
  if (![owner.server, owner.workspace, owner.project].every(validId)) return false
  if (owner.state !== undefined && owner.state !== "active") return false
  if (owner.archivedAt != null && owner.archivedAt !== "") return false
  if (!stamp(owner.workspaceCreated)) return false
  if (owner.projectCreated !== undefined && !stamp(owner.projectCreated)) return false
  if (owner.checkoutCreated !== undefined && owner.checkout === undefined) return false
  if (owner.session === undefined) return owner.sessionCreated === undefined
  return validId(owner.session) && stamp(owner.sessionCreated)
}

function stamp(value) {
  return typeof value === "string" && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value)
}

function snapshot(listing) {
  return (
    listing?.deleted === undefined &&
    Array.isArray(listing?.projects) &&
    Array.isArray(listing.workspaces) &&
    Array.isArray(listing.sessions) &&
    (listing.panes === undefined || Array.isArray(listing.panes)) &&
    (listing.checkouts === undefined || Array.isArray(listing.checkouts))
  )
}

function activeRow(rows, id, key = "id") {
  if (!validId(id)) unavailable()
  const row = unique(rows, key).find((item) => item[key] === id)
  if (!row || !active(row) || row.archivedAt != null) unavailable()
  return row
}

function active(row) {
  return (
    (row.isArchived === undefined || row.isArchived === false) &&
    row.retiredAt == null &&
    row.deletedAt == null &&
    !row.deleted &&
    !row.isDeleted &&
    !row.disabled &&
    !row.blocked &&
    row.enabled !== false &&
    (row.isActive === undefined || row.isActive === true)
  )
}

function localProject(owner, projects) {
  const project = activeRow(projects, owner.project)
  const replaced = owner.projectCreated !== undefined && owner.projectCreated !== project.createdAt
  if (replaced) unavailable()
  if (project.serverId !== undefined && project.serverId !== owner.server) unavailable()
  if (owner.botCreated !== undefined && project.isBot !== true) unavailable()
  if (project.isBot && (project.isScratch || !owner.session)) unavailable()

  if (project.locations === undefined) return project
  if (!Array.isArray(project.locations)) unavailable()
  const location = activeRow(project.locations, owner.server, "serverId")
  if (location.projectId !== project.id) unavailable()
  return project
}

function owned(row, owner) {
  return row.serverId === owner.server && row.projectId === owner.project
}

function localWorkspace(owner, workspaces) {
  const workspace = activeRow(workspaces, owner.workspace)
  if (!owned(workspace, owner) || workspace.isArchived !== false) unavailable()
  if (workspace.createdAt !== owner.workspaceCreated) unavailable()
  return workspace
}

function selectedCheckout(owner, workspace, checkouts = []) {
  const id = owner.checkout === undefined ? workspace.defaultCheckoutId : owner.checkout
  if (id === undefined) return undefined

  const checkout = activeRow(checkouts, id)
  if (!owned(checkout, owner) || !stamp(checkout.createdAt)) unavailable()
  const replaced =
    owner.checkoutCreated !== undefined && owner.checkoutCreated !== checkout.createdAt
  if (replaced) unavailable()
  if (!directory(checkout.path) || ambiguous(checkouts, checkout)) unavailable()
  if (!consistentRoot(workspace, checkout)) unavailable()
  return checkout
}

function consistentRoot(workspace, checkout) {
  if (workspace.defaultCheckoutId == null) return true
  const usesDefault = checkout.id === workspace.defaultCheckoutId
  if (!usesDefault && sameId(workspace.defaultCheckoutId, checkout.id)) return false
  if (workspace.rootDirectory == null) return true
  return usesDefault === (checkout.path === workspace.rootDirectory)
}

function directory(path) {
  if (typeof path !== "string" || /[\p{Cc}\p{Cs}]/u.test(path)) return false
  const paths = /^[a-z]:\\/i.test(path) ? win32 : posix
  return paths.isAbsolute(path) && !path.endsWith(paths.sep) && paths.normalize(path) === path
}

function ambiguous(checkouts, selected) {
  return checkouts.some((other) => {
    if (other === selected || other?.serverId !== selected.serverId) return false
    if (other.retiredAt != null) return false
    if (other.path === selected.path) return true
    if (selected.worktreeId != null && other.worktreeId === selected.worktreeId) return true
    return (
      selected.worktreeName != null &&
      other.projectId === selected.projectId &&
      other.worktreeName === selected.worktreeName
    )
  })
}

function selectedSession(owner, listing, workspace, checkout) {
  if (owner.session === undefined) return undefined
  const session = activeRow(listing.sessions, owner.session)
  if (!owned(session, owner) || session.workspaceId !== workspace.id) unavailable()
  if (session.createdAt !== owner.sessionCreated) unavailable()
  if (session.checkoutId != null && session.checkoutId !== checkout?.id) unavailable()
  if (checkout && session.cwd != null && session.cwd !== checkout.path) unavailable()

  const claims = listing.workspaces.filter((row) => sameId(row?.mainSessionId, session.id))
  const ownsMain = claims.length === 1 && workspace.mainSessionId === session.id
  if (claims.length && !ownsMain) unavailable()
  verifyPane(listing.panes, session, checkout)
  return session
}

function sameId(value, id) {
  return typeof value === "string" && value.toLowerCase() === id.toLowerCase()
}

function verifyPane(panes = [], session, checkout) {
  const links = panes.filter((row) => {
    const chat = row?.paneType === "chat" || row?.resourceKind === "session"
    return chat && sameId(row.resourceId, session.id)
  })
  if (!links.length) return
  const pane = activeRow(panes, links[0].id)
  if (links.length !== 1 || pane.workspaceId !== session.workspaceId) unavailable()
  if (pane.providerId !== "codevisor" || pane.paneType !== "chat") unavailable()
  if (pane.resourceKind !== "session" || pane.resourceId !== session.id) unavailable()
  if (pane.resourceServerId != null && pane.resourceServerId !== session.serverId) unavailable()
  if (pane.checkoutId != null && pane.checkoutId !== checkout?.id) unavailable()
}

function selectedGit(owner, workspace, checkout) {
  if (owner.checkout === undefined) return workspace.git ?? checkout?.git
  if (checkout.id !== workspace.defaultCheckoutId) return checkout.git
  return checkout.git ?? workspace.git
}

function head(git) {
  const branch = git?.branch
  if (typeof branch === "string" && !invalidBranch.test(branch)) {
    const name = safeText(branch)
    if (name) return name
  }
  const hash = git?.detachedHead
  if (typeof hash !== "string" || !/^[a-f0-9]{4,64}$/i.test(hash)) return ""
  return hash + " (detached)"
}

function label(value) {
  if (typeof value !== "string" || /[\\/]/.test(value)) return ""
  return safeText(value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim())
}

function safeText(value) {
  if (privateMarkup.test(value) || secret.test(value)) return ""
  return display(value.replace(identifier, "…"))
}

const invalidBranch = /[\s\p{Cc}\p{Cs}\p{Cf}\\:~]|(?:^|[=("'])\/|\/$|\/\/|(?:^|\/)\.\.?(?:\/|$)/u
const privateMarkup = /<\/?codevisor-|\]\(|:\/\//i
const secret = /\bbearer\s+\S|(?:token|api[_-]?key|password)["']?\s*[:=]/i
const identifier = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi

async function workspaceSize(get, workspace) {
  const timeout = Promise.withResolvers()
  const timer = setTimeout(() => timeout.resolve(undefined), sizeTimeoutMs)
  try {
    const response = await Promise.race([get("workspaces/" + workspace + "/size"), timeout.promise])
    return fileSize(response?.bytes)
  } catch {
    return ""
  } finally {
    clearTimeout(timer)
  }
}

const scale = 1000
const units = ["bytes", "kB", "MB", "GB", "TB", "PB"]

function fileSize(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return ""
  if (bytes === 0) return "Zero bytes"
  if (bytes === 1) return "1 byte"
  if (bytes < scale) return bytes + " bytes"

  let unit = 1
  while (bytes >= scale ** (unit + 1)) unit++
  const digits = Math.min(unit - 1, 2)
  const format = new Intl.NumberFormat("en", {
    maximumFractionDigits: digits,
    roundingMode: "halfEven",
    useGrouping: false
  })
  const amount = format.format(bytes / scale ** unit)
  if (amount === String(scale)) return "1 " + units[unit + 1]
  return amount + " " + units[unit]
}
