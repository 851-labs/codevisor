import { execFileSync } from "node:child_process"
import { join } from "node:path"

import { gitExecutable } from "@codevisor/worktrees"

import { all, file, folder } from "./same.mjs"

export const MISSING = "f".repeat(40)

export const gitIn = (cwd, ...args) => {
  const identity = ["-c", "user.name=Test", "-c", "user.email=t@example.test"]
  const settings = ["-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"]
  return execFileSync(gitExecutable(), [...identity, ...settings, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"]
  }).trim()
}

export const inside = (name, prepare) => (root) => prepare(join(root, name))

export const git =
  (...args) =>
  (root) => {
    gitIn(root, ...args)
  }

export const commitAll = (message) => all(git("add", "--all"), git("commit", "-q", "-m", message))

export const repository = (name) =>
  all(
    folder(name),
    inside(name, all(git("init", "-q"), file("kept.txt", "from git\n"), commitAll("first")))
  )

export const clone = (from, to) => git("clone", "-q", from, to)
