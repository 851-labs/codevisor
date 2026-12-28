import assert from "node:assert/strict"
import { test } from "node:test"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"
import { frameData, frameOptions, frameWorktree } from "./frame.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

function plan(...args) {
  const { values, tokens } = parseFrameArgs({ args, options: frameOptions })
  return frameWorktree(values, tokens).frame
}

test("the Add Project frame uses only the read-only view and never requests recents", async (t) => {
  const frame = plan("--worktree", "--new-project", "--hide-sidebar", "--dark")
  const f = await localServer(t)
  const client = await worktree(f.root, { frame })
  t.after(() => client.close())
  assert.equal(client.addProject, undefined)
  assert.equal(client.snapshot.project_access, true)
  assert.equal(client.snapshot.can_add_project, undefined)
  const data = await frameData(frame, client.snapshot, assert.fail)
  assert.equal(data.new_project, true)
  assert.equal(data.clone_repository, undefined)
  const clone = plan("--worktree", "--clone-repository", "--hide-sidebar", "--dark")
  assert.deepEqual(await frameData(clone, client.snapshot, assert.fail), {
    ...data,
    clone_repository: true
  })
  await assert.rejects(
    frameData(clone, { project_access: true, can_add_project: true }, assert.fail),
    /read-only worktree/
  )
  assert.equal(data.dark, true)
  assert.equal(data.sidebar, false)
  for (const nav of [{}, { project_access: true, can_add_project: true }])
    await assert.rejects(frameData(frame, nav, assert.fail), /read-only worktree/)
})

test("Add Project cannot be injected into a different screen", () => {
  assert.throws(() => plan("--new-project"), /--new-project/)
  assert.throws(() => plan("--clone-repository"), /--clone-repository/)
  assert.throws(
    () => plan("--worktree", "--clone-repository", "--clone-repository"),
    /--clone-repository/
  )
  for (const flags of [
    ["--new-project"],
    ["--worktree"],
    ["--palette"],
    ["--bots"],
    ["--draft-stdin"],
    ["--models"],
    ["--projects"],
    ["--harness", "main"],
    ["--tab", "a"],
    ["--attachment", "picture.png"]
  ]) {
    assert.throws(() => plan("--worktree", "--new-project", ...flags), /--new-project/)
    assert.throws(() => plan("--worktree", "--clone-repository", ...flags), /--clone-repository/)
  }
})
