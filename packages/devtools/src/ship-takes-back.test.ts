import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, onTestFinished } from "vitest"

import { parseShipArguments } from "./ship-arguments.ts"
import { checkTakenBackMerges, discloseReversions, takenBackMerges } from "./ship-takes-back.ts"

function repository() {
  const cwd = mkdtempSync(join(tmpdir(), "ship-history-"))
  onTestFinished(() => rmSync(cwd, { force: true, recursive: true }))
  const git = (...args: Array<string>) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgSign=false",
        ...args
      ],
      { cwd, encoding: "utf8" }
    ).trim()
  const write = (name: string, value: string) => writeFileSync(join(cwd, name), value)
  const commit = (subject: string) => {
    git("add", "-A")
    git("commit", "-qm", subject)
  }
  git("init", "-q", "-b", "main")
  write("one", "original")
  write("two words", "original")
  commit("Initial files")
  return { git, write, commit, changes: () => takenBackMerges(cwd, "main") }
}

it("stops a squash onto a moved main, including files deleted and recreated", () => {
  const { git, write, commit, changes } = repository()
  git("branch", "topic")
  write("one", "merged")
  commit("Edit (#3288)")
  git("rm", "two words")
  commit("Delete (#3289)")
  write("three", "added")
  commit("Add (#3290)")
  git("switch", "-q", "topic")
  write("four", "intended")
  commit("My work")
  git("reset", "--soft", "main")
  commit("Squashed")
  const matches = changes()
  expect(Object.fromEntries(matches)).toEqual({
    3288: ["one"],
    3289: ["two words"],
    3290: ["three"]
  })
  for (const allowed of [[], ["3288"], ["3288", "3289", "3290", "3291"]]) {
    expect(() => checkTakenBackMerges(matches, allowed)).toThrow(/--takes-back 3288,3289,3290/)
  }
})

it("accepts only the actual revert and records it once in the pull request", () => {
  const { git, write, commit, changes } = repository()
  write("one", "merged")
  commit("Edit (#12)")
  git("switch", "-qc", "topic")
  git("revert", "--no-edit", "HEAD")
  const { takesBack } = parseShipArguments(["--takes-back", "12"])
  const matches = changes()
  expect(() => checkTakenBackMerges(matches, ["13"])).toThrow(/#12\s+one/)
  checkTakenBackMerges(matches, takesBack)
  const body = discloseReversions("Reason", takesBack)
  expect(body).toBe("Reason\n\nTakes back #12.")
  expect(discloseReversions(body, takesBack)).toBe(body)
})

it("allows an ordinary edit and rejects an unused exception", () => {
  const { git, write, commit, changes } = repository()
  write("one", "merged")
  commit("Change (#12)")
  git("switch", "-qc", "topic")
  write("one", "further work")
  commit("Edit")
  const matches = changes()
  checkTakenBackMerges(matches, [])
  expect(() => checkTakenBackMerges(matches, ["12"])).toThrow(/Remove --takes-back/)
})

it("checks only the final tree when a branch goes back and forth", () => {
  const { git, write, commit, changes } = repository()
  write("one", "merged")
  commit("Edit (#12)")
  git("switch", "-qc", "topic")
  write("one", "original")
  commit("Temporarily undo")
  write("one", "merged")
  write("other", "kept")
  commit("Restore")
  expect(changes().size).toBe(0)
})

it("checks both paths when a merge renamed a file", () => {
  const { git, commit, changes } = repository()
  git("switch", "-qc", "rename")
  git("mv", "one", "renamed")
  commit("Rename")
  git("switch", "-q", "main")
  git("merge", "--no-ff", "-qm", "Merge pull request #15 from rename", "rename")
  git("switch", "-qc", "topic")
  git("mv", "renamed", "one")
  commit("Move back")
  expect(changes().get("15")).toEqual(["one", "renamed"])
})

it("includes the fiftieth merge and ignores the one before it", () => {
  const { git, write, commit, changes } = repository()
  write("one", "too old")
  commit("Outside (#1)")
  write("two words", "recent")
  commit("Inside (#2)")
  for (let pr = 3; pr <= 51; pr += 1) {
    write("other", String(pr))
    commit(`Other (#${pr})`)
  }
  git("switch", "-qc", "topic")
  write("one", "original")
  write("two words", "original")
  commit("Restore both")
  expect(Object.fromEntries(changes())).toEqual({ 2: ["two words"] })
})
