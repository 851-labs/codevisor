import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"

import { mac } from "./machine-reader-fixture.mjs"
import { studio, studioId } from "./sandbox-fixture.mjs"
import { sandboxRows } from "./sandbox-machines.mjs"

for (const provider of ["daytona", "apple-container"]) {
  test(
    provider + " opens a first chat in its assigned workspace and resumes it",
    mac,
    async (t) => {
      const f = await studio(t, provider)
      const choice = await f.list()
      assert.equal(choice.sandbox, true)
      assert.equal(choice.name, "Design Mac")
      assert.doesNotMatch(
        JSON.stringify(choice),
        /upstairs-pc|device-home|sandbox-studio|publicKey/
      )
      const { page, relay, fields, launch } = await f.open()
      assert.equal(page.sandbox_project, "project")
      assert.deepEqual(page.workspaces, [])
      const result = await launch()
      assert.equal(result.delivery, "accepted")
      assert.equal(result.workspace.id, studioId)
      const id = result.workspace.home.id
      assert.equal(f.workspace.mainSessionId, id)
      assert.deepEqual(
        f.data.log.map((row) => row.route),
        ["sessions", "sessions/" + id + "/prompt"]
      )
      assert.equal(f.data.log[0].body.workspaceId, studioId)
      assert.equal(f.data.log[0].body.projectId, f.item.remoteProjectId)
      assert.equal(f.data.log[0].body.deferAgentSession, true)
      assert.equal(f.data.log[1].body.text, fields.text)
      assert.equal(f.data.nav.workspaces.length, 1)
      const reopened = await f.join()
      assert.equal(reopened.machine_page.workspaces[0].home.id, id)
      assert.equal(reopened.machine_page.key, page.key)
      const current = await relay(id)
      assert.equal(current.lines[0].text, fields.text)
      const follow = {
        session: id,
        ticket: current.ticket,
        text: "And the budget?",
        files: [],
        retry: false
      }
      assert.equal((await relay("@send:" + JSON.stringify(follow))).delivery, "accepted")
      assert.equal(f.data.log[2].body.text, follow.text)
      assert.deepEqual(f.local, [])
      assert.deepEqual(f.pair.errors, [])
    }
  )
}

test(
  "a partially assigned sandbox adopts the verified checkout with its first session",
  mac,
  async (t) => {
    const f = await studio(t)
    delete f.workspace.defaultCheckoutId
    delete f.workspace.rootDirectory
    const { launch } = await f.open()
    assert.equal((await launch()).delivery, "accepted")
    assert.equal(f.workspace.defaultCheckoutId, f.checkout.id)
  }
)

test(
  "sandbox targets disallow scratch, unrelated projects and worktree creation",
  mac,
  async (t) => {
    const f = await studio(t)
    const { launch } = await f.open()
    for (const change of [
      { project: "" },
      { project: "other" },
      { run_location: "newWorktree" },
      { run_location: "sideChat", workspace: studioId }
    ]) {
      assert.equal((await launch(change)).ok, false)
    }
    assert.deepEqual(f.data.log, [])
  }
)

test(
  "only current assignments appear and independent machines cannot impersonate a sandbox",
  mac,
  async (t) => {
    const { item, boxes, next, origin, context } = await studio(t)
    for (const patch of [
      { deviceId: "different" },
      { machineId: "different" },
      { state: "destroying" },
      { state: "archived" },
      { power: "paused" },
      { createdOn: context.info.id },
      { createdOn: undefined },
      { provider: "tart" },
      { workspaceId: undefined },
      { workspaceId: "unverified" },
      { agentId: "another" },
      { expiresAt: "2020-01-02T03:04:05Z" },
      { expiresAt: "bad" },
      { profileId: 17 },
      { remoteProjectId: undefined }
    ]) {
      boxes[0] = { ...item, ...patch }
      assert.deepEqual((await next("@machines")).machine_choices, [])
    }
    boxes[0] = item
    origin.ownerDeviceId = "unrelated"
    assert.deepEqual((await next("@machines")).machine_choices, [])
    origin.ownerDeviceId = "codevisor-cloud"
    for (const field of ["id", "machineId", "deviceId", "workspaceId"]) {
      const second = {
        ...item,
        id: "sample",
        machineId: "peer",
        deviceId: "second",
        workspaceId: randomUUID(),
        [field]: item[field].toUpperCase()
      }
      assert.equal(sandboxRows([item, second], context.info).size, 0)
    }
    assert.equal(sandboxRows([item], context.info).size, 1)
  }
)

test("stale sandbox selections are rejected before trust or connection", mac, async (t) => {
  const f = await studio(t)
  const row = await f.list()
  f.item.workspaceId = randomUUID()
  assert.equal((await f.next("@join:" + row.key)).ok, false)
  assert.equal(f.pair.sockets.length, 0)
})

test("workspace labels, project and checkout are checked on every join", mac, async (t) => {
  const f = await studio(t)
  const original = structuredClone(f.workspace)
  for (const patch of [
    { labels: undefined },
    { labels: { "codevisor-sandbox": "another" } },
    { labels: { ...original.labels, private: "yes" } },
    { isArchived: true },
    { serverId: "wrong" },
    { projectId: "another" },
    { rootDirectory: "/srv/another" },
    { defaultCheckoutId: "foreign" }
  ]) {
    f.data.nav.workspaces = [{ ...original, ...patch }]
    assert.equal((await f.next("@join:" + (await f.list()).key)).ok, false)
  }
  assert.deepEqual(f.local, [])
  assert.deepEqual(f.data.log, [])
})

for (const [failure, change] of [
  [
    "archived",
    (f) => {
      f.item.state = "archived"
    }
  ],
  [
    "expired",
    (f) => {
      f.item.expiresAt = "2020-01-01T00:00:00Z"
    }
  ],
  [
    "provider",
    (f) => {
      f.origin.provider = "e2b"
    }
  ],
  [
    "reassigned",
    (f) => {
      f.workspace.labels["codevisor-sandbox"] = "other"
    }
  ],
  [
    "recreated",
    (f) => {
      f.workspace.createdAt = "2026-03-01T00:00:00Z"
    }
  ],
  [
    "checkout",
    (f) => {
      f.checkout.createdAt = "2026-03-01T00:00:00Z"
    }
  ],
  [
    "owner",
    (f) => {
      f.account.userId = "another"
    }
  ]
])
  test(
    "a sandbox that changed after model selection blocks session creation: " + failure,
    mac,
    async (t) => {
      const f = await studio(t)
      const { launch } = await f.open()
      change(f)
      assert.notEqual((await launch()).delivery, "accepted")
      assert.deepEqual(f.data.log, [])
      assert.deepEqual(f.local, [])
    }
  )

test("a changed assignment after session creation blocks the first prompt", mac, async (t) => {
  const f = await studio(t)
  const { launch } = await f.open()
  f.data.create = async (response) => {
    await f.create(response)
    f.workspace.labels["codevisor-sandbox"] = "superseded"
  }
  assert.notEqual((await launch()).delivery, "accepted")
  assert.deepEqual(
    f.data.log.map((row) => row.route),
    ["sessions"]
  )
})

test("only assigned workspaces appear in a sandbox", mac, async (t) => {
  const f = await studio(t)
  const nav = f.data.nav
  nav.workspaces.unshift({ ...f.workspace, id: randomUUID(), name: "Hidden", labels: {} })
  nav.projects.unshift({ ...nav.projects[0], id: "hidden", name: "Hidden" })
  const opened = await f.join()
  assert.doesNotMatch(JSON.stringify(opened), /Hidden/)
  assert.equal(opened.project_page.selected, "project")
  assert.equal(opened.project_page.projects.length, 1)
})
