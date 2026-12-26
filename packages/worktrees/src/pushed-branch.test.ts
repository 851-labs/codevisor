import { execFileSync } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { testTempDir } from "./git-test-support.js"
import { checkoutPushedBranch, pushedBranch } from "./pushed-branch.js"

const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"]
  })
    .toString()
    .trimEnd()

const remoteWithClones = () => {
  const root = testTempDir(join(tmpdir(), "codevisor-pushed-branch-"))
  const origin = join(root, "origin.git")
  git(root, "init", "--bare", "-b", "main", origin)
  const cloneAs = (name: string): string => {
    git(root, "clone", origin, name)
    return join(root, name)
  }
  const first = cloneAs("first")
  git(first, "commit", "--allow-empty", "-m", "init")
  git(first, "push", "-u", "origin", "HEAD:main")
  return { first, cloneAs }
}

describe("the pushed branch a sandbox comes back on", () => {
  it("checks out what was pushed and nothing that wasn't", async () => {
    const { first, cloneAs } = remoteWithClones()
    git(first, "checkout", "-b", "codevisor/pear")
    git(first, "commit", "--allow-empty", "-m", "pushed")
    git(first, "push", "-u", "origin", "codevisor/pear")
    git(first, "commit", "--allow-empty", "-m", "never pushed")
    writeFileSync(join(first, "notes.txt"), "never committed")

    const branch = await pushedBranch(first)
    const second = cloneAs("second")
    const found = await checkoutPushedBranch(second, branch ?? "")

    expect(branch).toBe("codevisor/pear")
    expect(found).toBe(true)
    expect(git(second, "status", "--branch", "--porcelain")).toBe(
      "## codevisor/pear...origin/codevisor/pear"
    )
    expect(git(second, "log", "-1", "--format=%s")).toBe("pushed")
    expect(existsSync(join(second, "notes.txt"))).toBe(false)
  })

  it("stays on the current branch when the remote no longer has the old one", async () => {
    const { cloneAs } = remoteWithClones()
    const second = cloneAs("second")

    expect(await checkoutPushedBranch(second, "codevisor/pear")).toBe(false)
    expect(git(second, "branch", "--show-current")).toBe("main")
  })

  it("has no branch to name when it was never pushed or the folder isn't a repository", async () => {
    const { first } = remoteWithClones()
    git(first, "checkout", "-b", "codevisor/plum")
    const folder = testTempDir(join(tmpdir(), "codevisor-pushed-branch-"))

    expect(await pushedBranch(first)).toBeUndefined()
    expect(await pushedBranch(folder)).toBeUndefined()
  })
})
