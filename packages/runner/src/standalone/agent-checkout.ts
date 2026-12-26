import { lstat, mkdir, realpath } from "node:fs/promises"

import { HttpFailure } from "@codevisor/machine-routes"
import { runGit } from "@codevisor/worktrees"

const worktrees = async (root: string) => {
  const list = await runGit("agent-worktrees", ["worktree", "list", "--porcelain", "-z"], root)
  return list
    .split("\0")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice(9))
}

const invalid = () => new HttpFailure(409, "This agent's checkout doesn't belong to this sandbox.")

export const ensureAgentCheckout = async (root: string, chatId: string, cwd: string) => {
  if (root === cwd) return
  const folder = root + "-worktrees"
  if (!/^[a-f0-9-]{36}$/i.test(chatId) || cwd !== folder + "/" + chatId) throw invalid()
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if (!(await lstat(folder)).isDirectory()) throw invalid()
  const existing = await lstat(cwd).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return undefined
  })
  if (existing) {
    if (!existing.isDirectory() || !(await worktrees(root)).includes(await realpath(cwd)))
      throw invalid()
    return
  }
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

export const checkAgentWorktrees = async (root: string) => {
  const canonical = await realpath(root)
  for (const path of await worktrees(root)) {
    if (!path.startsWith(canonical + "-worktrees/")) continue
    const changes = await runGit(
      "agent-changes",
      ["status", "--porcelain", "--untracked-files=normal"],
      path
    )
    if (changes)
      throw new HttpFailure(
        409,
        "Please commit and push changes in the agent worktree before archiving this sandbox."
      )
  }
}
