import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { buildPlan, developmentBundleId, parseBuildArgs, testClient } from "./dev-build.mjs"
import { parseFrameArgs } from "./dev-settings.mjs"
import { frameOptions, frameWorktree } from "./frame.mjs"

function harness(failure) {
  const calls = []
  function invoke(args, libraries = []) {
    calls.push({ args, libraries })
    if (args[1] === failure) throw new Error("failed " + failure)
  }
  async function prepare() {
    calls.push("syntax")
    if (failure === "syntax") throw new Error("failed syntax")
    return ["lib"]
  }
  return { calls, run: (filters, portable) => testClient(filters, invoke, prepare, portable) }
}

const check = { args: ["--frozen", "check"], libraries: [] }

test("portable tests enforce the preview lint gate before compiling the client", async () => {
  const lint = { args: ["--frozen", "lint"], libraries: [] }
  const broken = harness("lint")
  await assert.rejects(broken.run([], true), /failed lint/)
  assert.deepEqual(broken.calls, [lint])
  const app = harness()
  await app.run(["inspector"], true)
  assert.deepEqual(app.calls, [
    lint,
    check,
    "syntax",
    { args: ["--frozen", "test", "-k", "inspector"], libraries: ["lib"] }
  ])
})

test("a compiler error stops before preparing syntax or starting native tests", async () => {
  const app = harness("check")
  await assert.rejects(app.run(["input"]), /failed check/)
  assert.deepEqual(app.calls, [check])
})

test("a syntax build failure cannot reach native tests", async () => {
  const app = harness("syntax")
  await assert.rejects(app.run(), /failed syntax/)
  assert.deepEqual(app.calls, [check, "syntax"])
})

test("test setup checks once and preserves repeated filters and native libraries", async () => {
  const app = harness()
  await app.run(["search", "new tab"])
  assert.deepEqual(app.calls, [
    check,
    "syntax",
    { args: ["--frozen", "test", "-k", "search", "-k", "new tab"], libraries: ["lib"] }
  ])
})

test("the full suite reports a native test failure", async () => {
  const app = harness("test")
  await assert.rejects(app.run(), /failed test/)
  assert.deepEqual(app.calls.at(-1), { args: ["--frozen", "test"], libraries: ["lib"] })
})

test("reject invalid filters before doing any work", async () => {
  for (const term of ["", "  ", "--fail-fast"]) {
    const app = harness()
    await assert.rejects(app.run(["real", term]), /--filter/)
    assert.deepEqual(app.calls, [])
  }
})

test("development and optimized binaries have separate locations and build flags", () => {
  assert.deepEqual(buildPlan(), { directory: "build", args: ["--frozen", "build"] })
  assert.deepEqual(buildPlan(true), {
    directory: "build-dev",
    args: ["--frozen", "build", "--dev"]
  })
})

test("Mac development bundles keep the preview, normal client and checkout identities separate", () => {
  const ids = new Set()
  for (const cwd of ["/Users/test/project/", "/Users/test/project two/"]) {
    for (const dev of [true, false]) {
      const options = { dev: { type: "boolean" } }
      const args = dev ? ["--dev"] : []
      const id = (command) => developmentBundleId(cwd, parseBuildArgs(command, args, options).build)
      assert.equal(id("frame"), id("run"))
      assert.equal(id("build"), id("run"))
      for (const command of ["run", "preview"]) {
        assert.match(id(command), /^com\.851labs\.Codevisor\.Blood\.Development\.[a-f0-9]{12}$/)
        ids.add(id(command))
      }
    }
  }
  assert.equal(ids.size, 8)
})

test("build flags stay outside mode-specific frame options", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "blood-build-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const options = { ...frameOptions, dev: { type: "boolean" } }
  const args = ["--settings", "--dev", "--output", join(directory, "preview.png")]
  const { values, tokens, build } = parseBuildArgs("frame", args, options)
  assert.deepEqual(build, buildPlan(true))
  assert.equal(Object.hasOwn(values, "dev"), false)
  assert.equal(frameWorktree(values, tokens).reportUpdates, false)
  assert.deepEqual(
    tokens.map(({ name }) => name),
    ["settings", "output"]
  )
  assert.throws(() => parseFrameArgs({ args: [...args, "--dev"], options }), /--dev/)
  assert.throws(() => parseFrameArgs({ args: [...args, "--worktree"], options }), /--worktree/)
  assert.throws(() => parseFrameArgs({ args, options: frameOptions }), /settings/)
})
test("binary reuse follows the chosen mode for real windows and headless frames", () => {
  for (const command of ["run", "frame"]) {
    const options = { dev: { type: "boolean" }, "no-build": { type: "boolean" } }
    for (const dev of [true, false]) {
      const args = dev ? ["--no-build", "--dev"] : ["--no-build"]
      const { values, build } = parseBuildArgs(command, args, options)
      assert.deepEqual(build, buildPlan(dev))
      assert.deepEqual(values, { "no-build": true })
    }
  }
})

test("private frame input remains redacted on malformed build arguments", () => {
  const args = ["--dev", "--draft-stdin", "--bad-private-argument"]
  const options = { ...frameOptions, dev: { type: "boolean" } }
  assert.throws(
    () => parseBuildArgs("frame", args, options),
    (error) => {
      assert.match(error.message, /draft-stdin/)
      assert.doesNotMatch(error.message, /bad-private-argument/)
      return true
    }
  )
})

test("the distributable preview compiles its offline entry in a dedicated directory", () => {
  const options = {
    dev: { type: "boolean" },
    "no-build": { type: "boolean" },
    "build-only": { type: "boolean" }
  }
  for (const dev of [true, false]) {
    const args = dev ? ["--dev", "--no-build"] : ["--build-only"]
    const { build } = parseBuildArgs("preview", args, options)
    assert.deepEqual(build.args, [...buildPlan(dev).args, "codevisor.preview.main"])
    assert.equal(build.directory, dev ? "preview-dev" : "preview")
  }
  assert.throws(() => parseBuildArgs("preview", ["--build-only", "--no-build"], options), /either/)
  assert.throws(() => parseBuildArgs("preview", ["--worktree"], options), /worktree/)
})
