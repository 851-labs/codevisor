import { normalize } from "node:path/posix"
import { isDeepStrictEqual } from "node:util"

import { isUuid } from "../../packages/db/src/ids.ts"
import { cloneUrl } from "./clone-input.mjs"
import { launchProjects } from "./launch-project.mjs"
import { inspectCloneFolder } from "./project-folder.mjs"
import { registeredFolderAt, registeredProjectAt } from "./project-registration.mjs"
import { relayProfile } from "./remote-checkout.mjs"
import { identityKey } from "./repository-key.mjs"

export function cloneResult(input) {
  try {
    const { path, project, server } = verifiedReceipt(input, registeredProjectAt)
    if (input.inspect === undefined) inspectCloneFolder(input.repo, path)
    else checkDirectory(path, input.inspect)
    ensure(Object.keys(server).every((field) => server[field] === input.info[field]))
    return { navigation: input.navigation, project: project.id }
  } catch {
    throw new Error("Could not verify cloned project")
  }
}

export function connectedClone(input) {
  try {
    ensure(relayProfile(input.info))
    const { path, project } = verifiedReceipt(input, registeredFolderAt)
    return { path, project: project.id }
  } catch {
    throw new Error("Could not verify remote clone")
  }
}

function verifiedReceipt({ info, baseline, navigation, receipt, id, url }, find) {
  ensure(typeof id === "string" && isUuid(id) && id === id.toLowerCase())
  const server = { kind: info.kind, id: info.id, machineId: info.machineId }
  const key = repositoryKey(url)
  ensure(receipt.repoKey === key && repositoryKey(receipt.repoUrl) === key)
  const location = receipt.locations.find((row) => row.serverId === server.id)
  const path = location.folderPath

  const previous = find(server, baseline, path, 0)
  const project = find(server, navigation, path, baseline.eventCursor + 1)
  ensure(isDeepStrictEqual(project, receipt))
  checkRepository(navigation, server, project, location, key)
  checkClaims(navigation, project, path, key, id)
  checkClaims(baseline, previous, path, key, id)

  if (previous) checkAdoption(baseline, navigation, previous, project, path)
  else checkNewProject(baseline, navigation, project, location, id)

  return { server, project, path }
}

function ensure(condition) {
  if (!condition) throw new Error()
}

function checkRepository(navigation, server, project, location, key) {
  ensure(!location.isScratch && !location.isCloning && !location.cloning)
  const modes = [undefined, "projectDirectory", "newWorktree"]
  ensure(modes.includes(project.defaultRunLocation))
  const choice = { id: project.id, git: location.isGitRepository }
  const folders = launchProjects([choice], server.id, navigation)
  ensure(folders.get(project.id)?.repository?.key === key)
}

function checkAdoption(baseline, navigation, previous, project, path) {
  ensure(isDeepStrictEqual(previous, project))
  const before = baseline.checkouts.find((row) => row.path === path)
  const after = navigation.checkouts.find((row) => row.path === path)
  ensure(isDeepStrictEqual(before, after))
}

function checkNewProject(baseline, navigation, project, location, id) {
  ensure(project.id === id && project.origin === "codevisor")
  ensure(project.locations.length === 1)
  const places = baseline.projects.flatMap((row) => row.locations)
  ensure(!places.some((row) => sameId(row.id, location.id)))
  const checkout = navigation.checkouts.find((row) => row.path === location.folderPath)
  if (checkout) ensure(!baseline.checkouts.some((row) => sameId(row.id, checkout.id)))
  ensure(!baseline.checkouts.some((row) => sameId(row.projectId, id)))
}

function checkClaims(listing, target, path, key, id) {
  if (sameId(target?.id, id)) ensure(target.id === id)
  for (const project of listing.projects) {
    if (project !== target) {
      ensure(!sameId(project.id, id))
      ensure(project.repoKey?.toLowerCase() !== key)
      ensure(identityKey(project.repoUrl) !== key)
    }
    for (const location of project.locations) checkAlias(location.folderPath, path)
  }

  for (const row of listing.checkouts) {
    checkAlias(row.path, path)
    if (row.path === path) {
      ensure(!row.disabled && !row.blocked && row.enabled !== false)
      continue
    }
    if (!target || !sameId(row.projectId, target.id)) continue
    ensure(row.projectId === target.id)
    if (row.retiredAt == null) ensure(row.worktreeId && row.worktreeName)
  }
}

function sameId(left, right) {
  return typeof left === "string" && left.toLowerCase() === right.toLowerCase()
}

function checkAlias(candidate, path) {
  if (candidate === path) return
  const resolved = normalize(candidate).replace(/\/$/, "")
  ensure(resolved.normalize("NFC").toLowerCase() !== path.normalize("NFC").toLowerCase())
}

function checkDirectory(path, inspect) {
  const initial = inspect(path)
  ensure(Array.isArray(initial) && initial.length === 3)
  const identity = [...initial]
  ensure(identity.every((part) => typeof part === "bigint"))
  ensure(isDeepStrictEqual(identity, inspect(path)))
}

function repositoryKey(url) {
  const key = identityKey(cloneUrl(url))
  ensure(key)
  return key
}
