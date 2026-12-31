import { lstat, mkdir, realpath } from "node:fs/promises"

import { HttpFailure } from "@codevisor/machine-routes"
import {
  gitCurrentBranch,
  releaseBranch,
  removeWorktree,
  runGit,
  snapshotWorktree
} from "@codevisor/worktrees"
import { z } from "zod"

import { gitIdentity } from "./managed-work.js"

const worktrees = async (root: string) => {
  const list = await runGit("agent-worktrees", ["worktree", "list", "--porcelain", "-z"], root)
  const paths = list
    .split("\0")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice(9))
  return Promise.all(paths.map((path) => realpath(path).catch(() => path)))
}

const invalid = () => new HttpFailure(409, "This agent's checkout doesn't belong to this sandbox.")

const checkoutFolder = (root: string, chatId: string, cwd: string) => {
  const folder = root + "-worktrees"
  if (!/^[a-f0-9-]{36}$/i.test(chatId) || cwd !== folder + "/" + chatId) throw invalid()
  return folder
}

const hasCheckout = async (root: string, folder: string, cwd: string) => {
  const existing = await lstat(cwd).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return undefined
  })
  if (!existing) return false
  if (!existing.isDirectory() || !(await lstat(folder)).isDirectory()) throw invalid()
  if (!(await worktrees(root)).includes(await realpath(cwd))) throw invalid()
  return true
}

export const ensureAgentCheckout = async (root: string, chatId: string, cwd: string) => {
  if (root === cwd) return
  const folder = checkoutFolder(root, chatId, cwd)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if (!(await lstat(folder)).isDirectory()) throw invalid()
  if (await hasCheckout(root, folder, cwd)) return

  const branch = "codevisor/agent-" + chatId
  const local = "refs/heads/" + branch
  const remote = "refs/remotes/origin/" + branch
  const refs = (
    await runGit("agent-branches", ["for-each-ref", "--format=%(refname)", local, remote], root)
  ).split("\n")
  const base = refs.includes(remote) ? remote : "HEAD"
  const args = refs.includes(local) ? [cwd, branch] : ["-b", branch, cwd, base]
  await runGit("agent-worktree", ["worktree", "add", ...args], root)
}

export const retireAgentCheckout = async (root: string, chatId: string, cwd: string) => {
  if (cwd === root) return
  const folder = checkoutFolder(root, chatId, cwd)
  if (!(await hasCheckout(root, folder, cwd))) return

  const branch = "codevisor/agent-" + chatId
  if ((await gitCurrentBranch(cwd, process.env)) !== branch) throw invalid()
  await snapshotWorktree(root, cwd, chatId, gitIdentity())
  await removeWorktree(root, cwd)
  await releaseBranch(root, branch)
}

const checkoutUsers = z.array(
  z.object({ id: z.string(), cwd: z.string().optional(), isArchived: z.boolean().optional() })
)

export const retireUnusedCheckout = (root: string, navigation: () => Promise<unknown>) => {
  const retiring = new Map<string, Promise<void>>()
  const release = async (id: string, cwd: string) => {
    const users = checkoutUsers.parse(await navigation()).filter((session) => session.cwd === cwd)
    if (!users.some((session) => session.id === id) || users.some((session) => !session.isArchived))
      return
    const owner = users.find((session) => cwd === root + "-worktrees/" + session.id)
    if (owner) await retireAgentCheckout(root, owner.id, cwd)
  }
  return async (id: string, cwd: string) => {
    if (cwd === root) return
    const previous = retiring.get(cwd) ?? Promise.resolve()
    const task = previous.then(() => release(id, cwd))
    retiring.set(cwd, task)
    try {
      await task
    } finally {
      if (retiring.get(cwd) === task) retiring.delete(cwd)
    }
  }
}
