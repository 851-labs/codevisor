import { dirname, isAbsolute, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery.mjs"
import { validId } from "./records.mjs"

function exact(rows, field, id) {
  if (!Array.isArray(rows) || !validId(id)) return undefined
  const matches = rows.filter(
    (r) => typeof r?.[field] === "string" && r[field].toLowerCase() === id.toLowerCase()
  )
  return matches.length === 1 && matches[0][field] === id ? matches[0] : undefined
}

function enabled(row) {
  return (
    row &&
    !row.isArchived &&
    row.archivedAt == null &&
    !row.isBot &&
    !row.disabled &&
    !row.blocked &&
    row.enabled !== false &&
    typeof row.createdAt === "string" &&
    row.createdAt.length > 0
  )
}

export function localFolder(rows, server, id, scratch) {
  const project = exact(rows, "id", id)
  const location = exact(project?.locations, "serverId", server)
  const path = location?.folderPath
  if (
    !enabled(project) ||
    (scratch
      ? project.isScratch !== true
      : project.isScratch != null && project.isScratch !== false) ||
    typeof project.name !== "string" ||
    !project.name.trim() ||
    !enabled(location) ||
    location.projectId !== id ||
    !validId(location.id) ||
    typeof path !== "string" ||
    !isAbsolute(path) ||
    resolve(path) !== path ||
    dirname(path) === path ||
    /\p{Cc}/u.test(path)
  )
    throw new Error("No unique local checkout")
  return {
    project: id,
    name: project.name,
    scratch,
    created: project.createdAt,
    location: location.id,
    registered: location.createdAt,
    path
  }
}

function repository(rows, server, id) {
  const project = exact(rows, "id", id)
  const location = exact(project?.locations, "serverId", server)
  if (
    location?.isGitRepository !== true ||
    project.isScratch ||
    project.isCloning ||
    project.cloning ||
    project.deletedAt != null ||
    location.deletedAt != null
  )
    return undefined
  const base = project.worktreeBase
  if (
    base != null &&
    ![base.remote, base.branch].every(
      (v) => typeof v === "string" && v.trim() && !/\p{Cc}/u.test(v)
    )
  )
    return undefined
  return { key: project.repoKey, remote: base?.remote, branch: base?.branch }
}

export function verifyProject(plan, rows) {
  const folder = localFolder(rows, plan.server, plan.project, plan.scratch)
  if (
    Object.entries(folder).some(
      ([key, value]) => (key === "path" && plan.worktree ? plan.source : plan[key]) !== value
    ) ||
    !isDeepStrictEqual(plan.identity, checkoutIdentity(plan.path, plan.identity)) ||
    (plan.worktree &&
      !isDeepStrictEqual(
        plan.sourceIdentity,
        checkoutIdentity(folder.path, plan.sourceIdentity)
      )) ||
    (plan.repository &&
      !isDeepStrictEqual(plan.repository, repository(rows, plan.server, plan.project)))
  )
    throw new Error("Project changed")
}

export function launchFolder(rows, server, id, sandbox) {
  const assigned = sandbox && sandbox.machineId === server && sandbox.remoteProjectId === id
  return localFolder(rows, server, id, !!assigned && exact(rows, "id", id)?.isScratch === true)
}

export function launchProjects(projects, server, navigation, sandbox) {
  const available = new Map()
  for (const item of projects) {
    try {
      const folder = launchFolder(navigation.projects, server, item.id, sandbox)
      if (item.git === true) folder.repository = repository(navigation.projects, server, item.id)
      available.set(item.id, folder)
    } catch {
      item.unavailable = true
    }
  }
  return available
}
