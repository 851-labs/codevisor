import assert from "node:assert/strict"
import test from "node:test"

import { forkId } from "./fork-fixture.mjs"
import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { exampleFork } from "./remote-fork-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { studio } from "./sandbox-fixture.mjs"

async function fixture(t, mode) {
  const f = await activeOffice(t, mode)
  const model = exampleFork(f.data)
  const source = await f.relay(f.id)
  assert.ok(source.fork_ticket, JSON.stringify(Object.keys(source)))
  const request = { session: f.id, ticket: source.fork_ticket }
  const issue = () => f.relay("@fork:" + JSON.stringify(request))
  t.after(() => {
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
  })
  return { ...f, model, source, issue }
}
for (const mode of ["projectDirectory", "newWorktree"]) {
  test(
    "forking a connected " +
      mode +
      " retains the remote root and copied history without sending a prompt",
    mac,
    async (t) => {
      const f = await fixture(t, mode)
      const stale = await f.room.prepare(false)
      const result = await f.issue()
      assert.equal(result.ok, true, JSON.stringify({ result, sent: f.model.sent }))
      assert.equal(result.workspace.home.id, forkId)
      assert.notEqual(
        result.workspace.home.folder,
        f.room.snapshot().workspaces.find((w) => w.home.id === f.id).home.folder
      )
      assert.equal(f.room.routes.get(forkId).root, f.room.routes.get(f.id).root)
      assert.equal(f.room.routes.get(f.id), f.original)
      assert.deepEqual(f.model.sent, [{ route: "sessions/" + f.id + "/fork", length: 0 }])
      assert.equal((await f.issue()).ok, false)
      assert.equal(f.model.sent.length, 1)
      assert.throws(() => stale.apply())
      const copy = await f.relay(forkId)
      assert.equal(copy.ok, true)
      assert.equal(copy.lines.at(-1).text, "Chat forked")
      assert.equal(copy.lines[0].text, f.source.lines[0].text)
      assert.ok(copy.ticket)
      assert.equal(f.data.log.filter((e) => e.route.endsWith("/prompt")).length, 1)
      const fresh = await f.room.prepare(false)
      fresh.apply()
      assert.equal(f.room.snapshot().workspaces.length, 2)
    }
  )
}
test(
  "a new message after a fork goes to the new session and leaves the source unchanged",
  mac,
  async (t) => {
    const f = await fixture(t)
    const original = structuredClone(f.data.page.items)
    const result = await f.issue()
    assert.ok(result.ok)
    const { ticket } = await f.relay(forkId)
    const input = {
      session: forkId,
      ticket,
      text: "Compare the next draft.",
      files: [],
      retry: false
    }
    const response = await f.relay("@send:" + JSON.stringify(input))
    assert.equal(response.delivery, "accepted")
    assert.equal(f.data.log.at(-1).route, "sessions/" + forkId + "/prompt")
    const copy = await f.relay(forkId)
    assert.deepEqual(
      copy.lines.slice(-3).map((x) => x.text),
      ["Chat forked", input.text, "I compared the second draft in this fork."]
    )
    assert.deepEqual(f.data.page.items, original)
  }
)

test("a missing fork command never offers a remote fork", mac, async (t) => {
  const f = await activeOffice(t)
  const source = await f.relay(f.id)
  assert.equal(source.fork_ticket, undefined)
  assert.equal(remoteRoute("sessions/" + f.id + "/fork", "GET"), false)
})
test("a changed remote checkout rejects the original offer before forking", mac, async (t) => {
  const f = await fixture(t)
  f.nav.checkouts[0].path += "/moved"
  assert.equal((await f.issue()).ok, false)
  assert.deepEqual(f.model.sent, [])
})
for (const [name, change] of [
  [
    "copied workspace",
    ({ workspace }) => {
      workspace.mainSessionId = "elsewhere"
    }
  ],
  [
    "checkout",
    ({ session }) => {
      session.cwd += "/wrong"
    }
  ],
  [
    "parent",
    ({ result }) => {
      result.body.forkedFromAgentId = "wrong"
    }
  ],
  [
    "account",
    ({ result }) => {
      result.body.harnessAccountId = "other"
    }
  ],
  [
    "pane",
    ({ pane }) => {
      pane.resourceId = "wrong"
    }
  ]
]) {
  test(
    "an uncertain remote fork cannot implicitly retry after a different " + name,
    mac,
    async (t) => {
      const f = await fixture(t)
      f.model.change = change
      const reply = await f.issue()
      assert.equal(reply.ok, false)
      assert.equal(reply.reason, "unconfirmed")
      assert.equal((await f.issue()).ok, false)
      assert.equal(f.model.sent.length, 1)
      assert.equal(f.room.routes.has(forkId), false)
    }
  )
}
test("the assigned sandbox cannot fork into another workspace", mac, async (t) => {
  const f = await studio(t)
  const { relay, launch } = await f.open()
  const result = await launch()
  const { id } = result.workspace.home
  const model = exampleFork(f.data)
  const page = await relay(id)
  assert.equal(page.fork_ticket, undefined)
  assert.equal(remoteRoute("sessions/" + id + "/fork", "POST", true), false)
  assert.deepEqual(model.sent, [])
})
