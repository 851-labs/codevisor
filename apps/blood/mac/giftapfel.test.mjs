import assert from "node:assert/strict"
import { test } from "node:test"

import { checkArchive, kitArgs, workspaceKey } from "./giftapfel.mjs"

const args = (...parts) => kitArgs(["--frozen", ...parts])

test("Mac commands target the client and preserve its chosen entry and filters", () => {
  for (const command of ["check", "lint", "test"]) {
    assert.deepEqual(args(command), ["--frozen", command, "."])
  }
  assert.deepEqual(args("test", "-k", "sidebar"), ["--frozen", "test", ".", "-k", "sidebar"])
  assert.deepEqual(args("build", "--dev", "-o", "a"), [
    "--frozen",
    "build",
    "--dev",
    "-o",
    "a",
    "codevisor.main"
  ])
  assert.deepEqual(args("build", "codevisor.preview.main", "-o", "a"), [
    "--frozen",
    "build",
    "codevisor.preview.main",
    "-o",
    "a"
  ])
})

test("cached Giftapfel downloads require an exact archive digest", () => {
  for (const bytes of [Buffer.alloc(0), Buffer.from("not the pinned snapshot")]) {
    assert.throws(() => checkArchive(bytes), /Unexpected Giftapfel/)
  }
})

test("builds and checks cannot restage a running native test suite", () => {
  const keys = ["test", "check", "lint", "installed", "preview"].map(workspaceKey)
  assert.equal(new Set(keys).size, keys.length)
  for (const command of ["build", "frame", "run", "playground"])
    assert.equal(workspaceKey(command), workspaceKey("preview"))
})
