import fs from "node:fs"
import { basename, isAbsolute, join, resolve } from "node:path/posix"

import { worktreesRoot } from "../../packages/db/src/paths.ts"
import { checkoutIdentity } from "./delivery-rules.mjs"

export function inspectProjectFolder(path) {
  try {
    if (validPath(path) && ordinaryDirectory(path)) return checkoutIdentity(path)
  } catch {}
  throw new Error("Project folder unavailable")
}

function validPath(path) {
  return (
    typeof path === "string" &&
    path.isWellFormed() &&
    isAbsolute(path) &&
    resolve(path) === path &&
    basename(path).trim().length > 0 &&
    !/[\\\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\uFFFD]/u.test(path)
  )
}

function ordinaryDirectory(path) {
  const folders = ["/"]
  const root = worktreesRoot()
  for (const part of path.slice(1).split("/")) {
    const parent = folders.at(-1)
    if (reserved(parent, part.toLowerCase(), root)) return false
    const folder = join(parent, part)
    if (!fs.lstatSync(folder).isDirectory()) return false
    folders.push(folder)
  }

  fs.accessSync(path, fs.constants.R_OK | fs.constants.X_OK)
  return folders.every(ordinaryGitMetadata)
}

const reservedNames = new Set([
  ".git",
  ".codevisor",
  ".codevisor-development",
  ".herdman",
  "worktrees.noindex",
  "bots.noindex",
  "workspaces.noindex",
  ".trash.noindex"
])
const legacyNames = new Set(["bots", "workspaces", ".trash"])
const projectId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u

function reserved(parent, name, root) {
  if (reservedNames.has(name)) return true

  const managed = parent === root || basename(parent).toLowerCase() === "codevisor"
  return managed && (legacyNames.has(name) || projectId.test(name))
}

function entry(folder, name) {
  return fs.lstatSync(join(folder, name), { throwIfNoEntry: false })
}

function ordinaryGitMetadata(folder) {
  const marker = entry(folder, ".git")
  if (!marker) return !worktreeAdminDirectory(folder)
  if (!marker.isDirectory()) return false

  const git = join(folder, ".git")
  if (entry(git, "commondir") || entry(git, "gitdir")) return false
  for (const name of ["objects", "refs"]) {
    const directory = entry(git, name)
    if (directory && !directory.isDirectory()) return false
  }
  for (const name of ["HEAD", "config", "config.worktree"]) {
    const file = entry(git, name)
    if (file && !file.isFile()) return false
  }
  return true
}

function worktreeAdminDirectory(folder) {
  return entry(folder, "commondir") && (entry(folder, "gitdir") || entry(folder, "HEAD"))
}
