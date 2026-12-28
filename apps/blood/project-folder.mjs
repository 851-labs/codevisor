import fs from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path/posix"
import { isDeepStrictEqual } from "node:util"

import { worktreesRoot } from "../../packages/db/src/paths.ts"
import { checkoutIdentity } from "./delivery-rules.mjs"

export function inspectProjectFolder(path) {
  try {
    if (validPath(path) && directoryChain(path).folders.every(ordinaryGitMetadata)) {
      return checkoutIdentity(path)
    }
  } catch {}
  throw new Error("Project folder unavailable")
}

export function inspectCloneFolder(repo, path) {
  try {
    if (!validPath(path)) throw new Error()
    const development =
      validPath(repo) && dirname(path) === join(repo, "tmp", ".codevisor", "repos")
    const worktree = development ? repo : undefined
    const before = cloneDirectories(path, worktree)
    const identity = checkoutIdentity(path)
    const after = cloneDirectories(path, worktree)
    if (isDeepStrictEqual(before, after) && isDeepStrictEqual(identity, after.chain.at(-1))) {
      return identity
    }
  } catch {}
  throw new Error("Project folder unavailable")
}

function cloneDirectories(path, worktree) {
  const { folders, chain } = directoryChain(path, worktree)
  const start = worktree ? folders.indexOf(worktree) + 1 : 0
  if (!folders.slice(start).every(ordinaryGitMetadata)) throw new Error()
  if (worktree && !entry(worktree, ".git")?.isFile() && !ordinaryGitMetadata(worktree)) {
    throw new Error()
  }
  if (worktreeAdminDirectory(path)) throw new Error()

  const git = join(path, ".git")
  const metadata = [git, join(git, "objects"), join(git, "refs")].map(checkoutIdentity)
  for (const name of ["HEAD", "config"]) {
    if (!entry(git, name)?.isFile()) throw new Error()
  }
  return { chain, metadata }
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

function directoryChain(path, worktree) {
  const folders = ["/"]
  const chain = []
  const root = worktreesRoot()
  for (const part of path.slice(1).split("/")) {
    const parent = folders.at(-1)
    const folder = join(parent, part)
    if (!developmentAncestor(folder, worktree) && reserved(parent, part.toLowerCase(), root)) {
      throw new Error()
    }
    const stat = fs.lstatSync(folder, { bigint: true })
    if (!stat.isDirectory()) throw new Error()
    chain.push([stat.dev, stat.ino, stat.birthtimeNs])
    folders.push(folder)
  }

  fs.accessSync(path, fs.constants.R_OK | fs.constants.X_OK)
  return { folders, chain }
}

function developmentAncestor(folder, worktree) {
  if (!worktree) return false
  if (folder === worktree || worktree.startsWith(folder + "/")) return true
  return folder === join(worktree, "tmp", ".codevisor")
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
