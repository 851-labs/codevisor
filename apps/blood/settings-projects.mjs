import { isAbsolute, normalize } from "node:path/posix"
import { isDeepStrictEqual } from "node:util"

import { localProjectGroups } from "./project-choices.mjs"
import { unique } from "./workspaces.mjs"

const maxLocations = 32
const maxPathBytes = 4096
const maxLabelBytes = 512
const maxReplyBytes = 768 * 1024
const nameOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" })

export function settingsProjects(info, navigation, projects) {
  const server = { kind: info.kind, id: info.id, machineId: info.machineId }
  const installed = installedGroups(server, navigation, projects)

  return function verify(listing) {
    if (!installed || !sameServer(server, info) || !localSnapshot(server, listing))
      throw new Error("Invalid project snapshot")

    const groups = localProjectGroups(server, listing).filter(({ choice, members }) => {
      const expected = installed.get(choice.id)
      return expected && isDeepStrictEqual(expected, groupIdentity(server, members))
    })
    return projectRows(groups.toSorted(compareGroups))
  }
}

export function safeProjectPath(path) {
  if (!safeText(path, maxPathBytes) || !isAbsolute(path)) return false
  if (path.endsWith("/") || normalize(path) !== path) return false
  if (/[\\:@?=]|%[a-f\d]{2}/i.test(path)) return false
  return path
    .slice(1)
    .split("/")
    .every((part) => part.trim() === part)
}

function installedGroups(server, navigation, projects) {
  if (!localSnapshot(server, navigation)) return undefined
  const choices = new Map(unique(projects).map((row) => [row.id, row]))
  const installed = new Map()
  for (const { choice, members } of localProjectGroups(server, navigation)) {
    if (!isDeepStrictEqual(choice, choices.get(choice.id)) || sensitive(choice.id)) continue
    const identity = groupIdentity(server, members)
    if (identity) installed.set(choice.id, identity)
  }
  return installed
}

function sameServer(server, info) {
  return server.kind === info.kind && server.id === info.id && server.machineId === info.machineId
}

function localSnapshot(server, listing) {
  return (
    server.kind === "local" &&
    Number.isSafeInteger(listing?.eventCursor) &&
    listing.eventCursor >= 0 &&
    ownedBy(server, listing)
  )
}

function ownedBy(server, row) {
  return (
    (row.serverId === undefined || row.serverId === server.id) &&
    (row.machineId === undefined || row.machineId === server.machineId)
  )
}

function groupIdentity(server, members) {
  const identity = new Map()
  for (const { project, location, checkout, folder, git, worktree } of members) {
    if (!ownedBy(server, project) || !ownedBy(server, location)) return undefined
    if (checkout && !ownedBy(server, checkout)) return undefined

    const { id, origin, repoKey } = project
    identity.set(id, { folder, origin, repoKey, git, worktree })
  }
  return identity
}

function compareGroups({ choice: left }, { choice: right }) {
  return nameOrder.compare(left.name, right.name) || left.id.localeCompare(right.id, "en")
}

function projectRows(groups) {
  const rows = groups.map(projectRow)
  let remaining = maxReplyBytes - jsonBytes(rows)
  for (const [index, { primary, members }] of groups.entries()) {
    const { locations } = rows[index]
    if (!locations.length) continue
    for (const member of members) {
      if (locations.length === maxLocations) break
      if (member === primary) continue
      const { path } = member.folder
      if (!safeProjectPath(path)) continue
      const bytes = jsonBytes(path) + 1
      if (bytes > remaining) continue
      locations.push(path)
      remaining -= bytes
    }
  }
  return rows
}

function projectRow({ primary }) {
  const { id, project, folder, repoKey } = primary
  return {
    id,
    repository: safeText(repoKey, maxLabelBytes) ? repoKey : "",
    locations: safeProjectPath(folder.path) ? [folder.path] : [],
    base_branch: baseBranch(project.worktreeBase)
  }
}

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value))
}

export function baseBranch(base) {
  if (!base || typeof base !== "object" || Array.isArray(base)) return ""
  const { remote, branch } = base
  if (!safeText(remote, maxLabelBytes) || !safeText(branch, maxLabelBytes)) return ""
  if (!refPart(remote) || !branch.split("/").every(refPart)) return ""
  const value = remote + "/" + branch
  return Buffer.byteLength(value) <= maxLabelBytes ? value : ""
}

export function refPart(part) {
  if (part.includes("..") || part.endsWith(".") || part.endsWith(".lock")) return false
  return /^[\p{L}\p{N}_+][\p{L}\p{M}\p{N}._+-]*$/u.test(part)
}

function safeText(value, limit) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= limit &&
    jsonBytes(value) <= limit + 2 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFD]/u.test(value) &&
    !sensitive(value)
  )
}

const credential = /\b(?:bearer|basic)\s+\S|(?:token|api[_-]?key|password|secret)["']?\s*[:=]/i
const token = /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-|sk-|npm_|pypi-|eyJ[\w-]+\.)[\w-]+/i
const accessKey = /\b(?:(?:AKIA|ASIA)[A-Z0-9]{16}|sk_(?:test|live)_[\w-]+)/i

function sensitive(value) {
  return credential.test(value) || token.test(value) || accessKey.test(value)
}

export async function readProjectSettings(route, projects, get) {
  const folder = await get("projects/clone-settings")
    .then((data) => data?.baseFolder)
    .catch(() => undefined)
  const rows = await projects.inspectProjects()
  return {
    ok: true,
    route,
    project_rows: rows,
    clone_folder: safeProjectPath(folder) ? folder : ""
  }
}
