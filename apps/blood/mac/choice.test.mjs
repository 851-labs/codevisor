import assert from "node:assert/strict"
import { test } from "node:test"

import { connectionChoice } from "./choice.mjs"

test("local mode requires a single explicit Mac run choice", () => {
  assert.equal(connectionChoice("run", [], { worktree: true }, "darwin"), undefined)
  for (const local of ["read-only", "interactive"]) {
    const options = ["--local=" + local]
    assert.equal(connectionChoice("run", options, { local, dark: true }, "darwin"), local)
    for (const platform of ["linux", "win32"])
      assert.throws(() => connectionChoice("run", options, { local }, platform))
    assert.throws(() => connectionChoice("frame", options, { local }, "darwin"))
    assert.throws(() =>
      connectionChoice("run", ["--local=read-only", ...options], { local }, "darwin")
    )
    for (const key of [
      "worktree",
      "live",
      "manage-harnesses",
      "tab",
      "attachment",
      "harness",
      "model",
      "effort"
    ])
      assert.throws(() => connectionChoice("run", options, { local, [key]: true }, "darwin"))
  }
  for (const local of ["", "live", "yes", "interactive ", "readonly"])
    assert.throws(() => connectionChoice("run", ["--local", local], { local }, "darwin"))
})
