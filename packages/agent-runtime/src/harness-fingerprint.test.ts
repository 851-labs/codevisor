import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { expect, it, onTestFinished } from "vitest"

import { readHarnessFingerprint } from "./harness-fingerprint.js"

const setUp = () => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-fingerprint-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  for (const tree of ["home/one", "home/two"]) write(`${tree}/.git`, "gitdir: elsewhere")
  write("bin/codex", "1.0")
  const read = (tree: string, harnessId = "codex", env: NodeJS.ProcessEnv = {}) =>
    readHarnessFingerprint(harnessId, join(root, "bin/codex"), join(root, "home", tree), {
      HOME: join(root, "home"),
      ...env
    })
  return { root, write, read }
}

it("is the same for two worktrees with the same settings", async () => {
  const { read, write } = setUp()
  for (const tree of ["one", "two"]) {
    write(`home/${tree}/.codex/config.toml`, 'model = "a"')
    write(`home/${tree}/.agents/skills/ship/SKILL.md`, "Ship it")
  }
  write("home/two/src/main.ts", "code")

  expect(await read("one")).toEqual(await read("two"))
  expect(await read("two/src")).toEqual(await read("two"))
})

it.each([
  ["its own settings", ".codex/config.toml"],
  ["a skill", ".agents/skills/ship/SKILL.md"],
  ["a command", ".claude/commands/ship.md"],
  ["its environment", ".envrc"]
])("tells a project apart by %s", async (_case, path) => {
  const { read, write } = setUp()
  const before = await read("one")
  write(`home/one/${path}`, "changed")
  const after = await read("one")

  expect(after.project).not.toBe(before.project)
  expect(after.program).toBe(before.program)
})

it("notices another version, the user's settings and the account's own folder", async () => {
  const { read, root, write } = setUp()
  const seen = [await read("one")]
  rmSync(join(root, "bin/codex"))
  write("bin/codex.new", "other file")
  write("bin/codex", "2.0")
  seen.push(await read("one"))
  write("home/.codex/config.toml", 'model = "b"')
  seen.push(await read("one"))
  write("profile/config.toml", 'model = "c"')
  seen.push(await read("one", "codex", { CODEX_HOME: join(root, "profile") }))

  expect(new Set(seen.map(({ program }) => program)).size).toBe(4)
  expect(new Set(seen.map(({ project }) => project)).size).toBe(1)
})

it("reads a program without known settings files and a folder outside any repository", async () => {
  const { read, root } = setUp()
  const unknown = await readHarnessFingerprint("unknown", undefined, root, {})

  expect(unknown).toEqual(await readHarnessFingerprint("unknown", undefined, root, {}))
  expect((await read("", "opencode")).project).toBe((await read("", "opencode")).project)
})
