import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, utimesSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { gitDiff } from "./git-review.js"
import { makeGitRepo } from "./git-test-support.js"
import { gitExecutable } from "./git.js"
import { recordTurnStartSnapshot } from "./turn-start-snapshot.js"

const holdGitAdd = (root: string) => {
  const bin = join(root, "bin")
  const started = join(root, "started")
  mkdirSync(bin)
  execFileSync("mkfifo", [started])
  const git = join(bin, "git")
  writeFileSync(
    git,
    `#!/bin/sh
case " $* " in
  *" add "*) echo $$ > "${started}"; exec sleep 600 ;;
esac
exec "${gitExecutable()}" "$@"
`
  )
  chmodSync(git, 0o755)
  return {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
    addPid: async () => Number(await readFile(started, "utf8"))
  }
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe.skipIf(process.platform === "win32")("a turn start scan that takes too long", () => {
  it("stops git at the deadline", async () => {
    const { root, repo } = makeGitRepo(true)
    const { env, addPid } = holdGitAdd(root)
    const deadline = new AbortController()

    const recording = recordTurnStartSnapshot(repo, { env, signal: deadline.signal })
    const pid = await addPid()
    expect(isRunning(pid)).toBe(true)
    deadline.abort()

    expect(await recording).toBe(false)
    expect(isRunning(pid)).toBe(false)
  })

  it("gives way to a newer turn in the same folder", async () => {
    const { root, repo } = makeGitRepo(true)
    const { env, addPid } = holdGitAdd(root)

    const older = recordTurnStartSnapshot(repo, { env })
    const pid = await addPid()
    writeFileSync(join(repo, "tracked.txt"), "before the newer turn\n")
    const newer = recordTurnStartSnapshot(repo)

    expect(await Promise.all([older, newer])).toEqual([false, true])
    expect(isRunning(pid)).toBe(false)
    writeFileSync(join(repo, "tracked.txt"), "after\n")
    expect((await gitDiff(repo, "lastTurn")).files).toMatchObject([
      { path: "tracked.txt", oldText: "before the newer turn\n", newText: "after\n" }
    ])
  })

  it("keeps an edit Git can only spot by the age of its index out of the turn", async () => {
    const { repo } = makeGitRepo()
    const git = (...args: ReadonlyArray<string>) => execFileSync("git", args, { cwd: repo })
    const edited = join(repo, "edited")
    const sameMoment = new Date("2026-01-01T00:00:00Z")
    git("config", "core.trustctime", "false")
    writeFileSync(edited, "one\n")
    utimesSync(edited, sameMoment, sameMoment)
    git("add", "edited")
    writeFileSync(edited, "two\n")
    utimesSync(edited, sameMoment, sameMoment)
    utimesSync(join(repo, ".git", "index"), sameMoment, sameMoment)

    await recordTurnStartSnapshot(repo)
    writeFileSync(join(repo, "written-by-agent"), "new\n")

    expect((await gitDiff(repo, "lastTurn")).files).toMatchObject([{ path: "written-by-agent" }])
    expect(git("show", "refs/worktree/codevisor/turn-start:edited").toString()).toBe("two\n")
  })
})
