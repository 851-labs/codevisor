import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, sessionId } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { fixture } from "./sidebar-fixture.mjs"
import { worktree } from "./worktree.mjs"

const id = "workspace"
const name = "Design  review 👩🏾‍💻"
const line = "@rename:" + JSON.stringify({ id, before: "Workspace", name })

test("only an interactive live client can patch a workspace, using the server's flat response", async (t) => {
  const seen = []
  const { root, prompts } = await localServer(t, {
    rename(body, row) {
      seen.push(body)
      return { status: 200, body: Object.assign(row, body) }
    }
  })
  for (const options of [{}, { frame: {} }]) {
    const view = await worktree(root, options)
    t.after(() => view.close())
    assert.equal(view.rename, undefined)
    assert.equal(Boolean(view.snapshot.workspaces[0].rename), Boolean(options.frame))
  }
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  assert.equal(client.snapshot.workspaces[0].rename, true)
  const expected = { route: "@rename", ok: true, key: id, name, main_session_id: sessionId }
  assert.deepEqual(await client.rename(line), expected)
  assert.deepEqual(await client.rename(line), expected)
  assert.deepEqual(seen, [{ name, hasCustomName: true }])
  assert.deepEqual(prompts, [])
})

for (const mode of ["replaced", "unexpected status"]) {
  test("the rename bridge rejects a matching response on " + mode, async (t) => {
    let count = 0
    const { root } = await localServer(t, {
      rename(body, row, info) {
        count++
        if (mode === "replaced") info.machineId = "replacement"
        return { status: mode === "replaced" ? 200 : 201, body: { ...row, ...body } }
      }
    })
    const client = await worktree(root, { live: true })
    t.after(() => client.close())
    assert.deepEqual(await client.rename(line), { route: "@rename", ok: false })
    assert.equal(count, 1)
  })
}

function renamed(navigation, nextName) {
  const listing = structuredClone(navigation)
  listing.eventCursor++
  Object.assign(listing.workspaces[0], { name: nextName, hasCustomName: true })
  return listing
}

test("the sidebar emits a name change once even with no activity, including a later revert", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  const next = renamed(navigation, name)
  await f.refresh(next, [{ id, name, main_session_id: sessionId, tabs: [] }])
  const steady = renamed(next, name)
  await f.refresh(steady, [])
  await f.refresh(renamed(steady, "Workspace"), [
    { id, name: "Workspace", main_session_id: sessionId, tabs: [] }
  ])
})

test("a late sidebar response cannot replace a confirmed name after refresh", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  const next = renamed(navigation, name)
  const stale = await f.load(next.eventCursor)
  f.invalidate()
  await stale(renamed(navigation, "Outdated"))
  await f.refresh(next, [{ id, name, main_session_id: sessionId, tabs: [] }])
})

test("a pending name is invalidated on refresh before the next sidebar poll", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  const next = renamed(navigation, name)
  const stale = await f.load(next.eventCursor)
  await stale(next)
  f.invalidate()
  await f.refresh(next, [{ id, name, main_session_id: sessionId, tabs: [] }])
})

test("an unrelated fallback chat never receives the main chat's name", async (t) => {
  const { navigation } = chat()
  navigation.workspaces[0].mainSessionId = "closed"
  const f = fixture(t, navigation)
  const next = renamed(navigation, name)
  await f.refresh(next, [{ id, name, tabs: [] }])
  const replacement = renamed(next, "Other")
  replacement.workspaces[0].createdAt = "later"
  await f.refresh(replacement, [])
})

test("an immediate external revert is visible even before the sidebar sees the intervening rename", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  f.invalidate(id)
  await f.refresh(renamed(navigation, "Workspace"), [
    { id, name: "Workspace", main_session_id: sessionId, tabs: [] }
  ])
})
