import assert from "node:assert/strict"
import test from "node:test"

import { frameData } from "./frame.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const flags = { worktree: [true], projects: [true], size: "1280x820", scale: "1" }

test("project frames use the verified local choices without enrolling favorite writes", async (t) => {
  const fixture = await localServer(t)
  const client = await worktree(fixture.root, { frame: flags })
  t.after(() => client.close())
  const frame = await frameData(flags, client.snapshot, async () =>
    assert.fail("unexpected model request")
  )
  assert.equal(frame.projects, true)
  assert.deepEqual(frame.navigation.projects, [
    { id: "project", name: "Project", git: false, locations: 1, worktree: false }
  ])
  assert.deepEqual(frame.navigation.project_stars, [])
  assert.equal(frame.navigation.can_star_projects, undefined)
  assert.equal(client.star, undefined)
  assert.equal(client.start, undefined)
})

test("project frames require one worktree and reject simultaneous views", async () => {
  for (const conflict of [
    { worktree: undefined },
    { worktree: [true, true] },
    { projects: [true, true] },
    { tab: "chat" },
    { models: true },
    { bots: [true] },
    { preview: true },
    { inspector: true },
    { opening: [true] },
    { harnesses: [true] },
    { attachment: ["file"] },
    { palette: [true] },
    { "sidebar-drawer": [true] }
  ]) {
    await assert.rejects(
      () => frameData({ ...flags, ...conflict }, {}, async () => assert.fail("unexpected content")),
      /--projects/
    )
  }
})

test("project search measurements can include a multiline starter draft without a write", async () => {
  const data = await frameData(
    { ...flags, "draft-stdin": true, dark: true, size: "420x320", scale: "2" },
    {},
    undefined,
    [Buffer.from("alpha\nbeta")]
  )
  assert.equal(data.draft, "alpha\nbeta")
  assert.equal(data.projects, true)
  assert.equal(data.width, 420)
})

test("the worktree profile retains No project favorites between interactive launches", async (t) => {
  const fixture = await localServer(t)
  const client = await worktree(fixture.root)
  t.after(() => client.close())
  assert.equal(client.snapshot.can_star_projects, true)
  const result = await client.star('@project-star:{"id":"","favorite":true}')
  assert.deepEqual(result, {
    route: "@project-star",
    ok: true,
    key: "",
    enabled: true,
    project_stars: [""]
  })
  const verified = await worktree(fixture.root, { frame: flags })
  t.after(() => verified.close())
  assert.deepEqual(verified.snapshot.project_stars, [""])
  assert.deepEqual(fixture.pages.get("/v1/sync/client-preferences").entries, [])
})
