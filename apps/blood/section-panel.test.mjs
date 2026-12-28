import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const stamp = { wallMs: 100, counter: 0, deviceId: "private" }
const first = "section:alpha"
const second = "section:beta"
const pinned = "@pin:" + JSON.stringify({ id: "workspace", pinned: true })
const failed = { route: "@section", ok: false }

function entry(key, name, position) {
  return { key, value: { name, position }, timestamp: stamp }
}

async function sample(t, { live = false } = {}) {
  const fixture = await localServer(t)
  const sync = {
    namespace: "workspace-sections",
    entries: [
      entry(second, "Beta", "20"),
      entry(first, "Alpha", "10"),
      { key: "member:workspace", value: { section: "alpha" }, timestamp: stamp }
    ]
  }
  fixture.pages.set("/v1/sync/workspace-sections", sync)
  const navigation = fixture.pages.get("/v1/navigation")
  const owner = navigation.workspaces[0]
  navigation.workspaces.push({ ...owner, id: "another", name: "Another", mainSessionId: null })
  const open = async (options = {}) => {
    const client = await worktree(fixture.root, { live, ...options })
    t.after(() => client.close())
    return client
  }
  const client = await open()
  let revision = client.snapshot.section_revision
  const send = async (action, values) => {
    const packet = { action, key: "", workspace: "", title: "", revision, ...values }
    const reply = await client.section("@section:" + JSON.stringify(packet))
    if (reply.ok) {
      assert.equal(reply.route, "@section")
      assert.doesNotMatch(JSON.stringify(reply), /private|wallMs|navigation|member:|createdAt/)
      revision = reply.layout.revision
    }
    return reply
  }
  return { ...fixture, open, send, owner, client, sync, navigation }
}

function rows(snapshot) {
  return snapshot.workspaces.map(({ id, section }) => ({ id, section }))
}

test("sections start from the current server list and edits persist locally without touching sync", async (t) => {
  const { open, send, client, sync, root, files, prompts } = await sample(t)
  const original = structuredClone(sync)
  assert.deepEqual(client.snapshot.sections, [
    { key: first, title: "Alpha" },
    { key: second, title: "Beta" }
  ])
  assert.equal(existsSync(join(root, "tmp", "blood", "profile")), false)
  const created = await send("create", { title: "  Third ✨  ", anchor: "" })
  const key = created.key
  assert.match(key, /^section:local-[a-f0-9-]{36}$/)
  assert.deepEqual(created.layout.sections.at(-1), { key, title: "Third ✨" })
  assert.equal((await send("up", { key })).ok, true)
  assert.equal((await send("down", { key: first })).ok, true)
  assert.equal((await send("rename", { key: first, title: "  New name " })).ok, true)
  const moved = await send("assign", { workspace: "another", key, anchor: "" })
  assert.deepEqual(moved.layout.sections, [
    { key, title: "Third ✨" },
    { key: first, title: "New name" },
    { key: second, title: "Beta" }
  ])
  const frame = await open({ frame: { worktree: [true], size: "1280x820" } })
  assert.equal(frame.section, undefined)
  assert.equal(frame.snapshot.section_revision, undefined)
  assert.deepEqual(frame.snapshot.sections, moved.layout.sections)
  assert.deepEqual(rows(frame.snapshot), moved.layout.rows)
  assert.deepEqual(rows(frame.snapshot), [
    { id: "another", section: key },
    { id: "workspace", section: first }
  ])
  const remove = await send("delete", { key })
  assert.equal(remove.layout.rows.find((r) => r.id === "another").section, "list")
  assert.equal((await send("delete", { key: first })).ok, true)
  const next = await open()
  assert.deepEqual(next.snapshot.sections, [{ key: second, title: "Beta" }])
  assert.ok(next.snapshot.workspaces.every((row) => row.section === "list"))
  assert.deepEqual(sync, original)
  assert.deepEqual(files, [])
  assert.deepEqual(prompts, [])
})

test("custom sections can cross several headings in either direction", async (t) => {
  const { open, send } = await sample(t)
  const third = (await send("create", { title: "Third" })).key
  const last = (await send("create", { title: "Fourth" })).key

  const front = await send("before", { key: last, anchor: first })
  assert.equal(front.key, last)
  assert.deepEqual(
    front.layout.sections.map((section) => section.key),
    [last, first, second, third]
  )
  const end = await send("after", { key: first, anchor: third })
  assert.equal(end.key, first)
  assert.deepEqual(
    end.layout.sections.map((section) => section.key),
    [last, second, third, first]
  )
  assert.deepEqual(await send("after", { key: first, anchor: third }), end)
  const { snapshot } = await open()
  assert.deepEqual(snapshot.sections, end.layout.sections)
  assert.equal(snapshot.section_revision, end.layout.revision)
})

test("create and assign is atomic, assignments survive pinning and explicitly leaving a synced group", async (t) => {
  const { open, client, send } = await sample(t, { live: true })
  assert.equal((await client.pin(pinned)).ok, true)
  const created = await send("create", { title: "New", workspace: "workspace" })
  assert.equal(created.layout.rows[0].section, created.key)
  assert.equal((await send("assign", { key: "list", workspace: "workspace" })).ok, true)
  const next = await open()
  assert.deepEqual(next.snapshot.pinned, ["workspace"])
  assert.ok(next.snapshot.workspaces.every((row) => row.section === "list"))
  assert.equal(next.snapshot.sections.length, 3)
})

test("a different reader cannot silently replace newer group choices", async (t) => {
  const { open, send, client } = await sample(t)
  const other = await open()
  const revision = client.snapshot.section_revision
  assert.equal((await send("rename", { key: second, title: "From here" })).ok, true)
  const line =
    "@section:" +
    JSON.stringify({ action: "delete", key: second, workspace: "", title: "", revision })
  assert.deepEqual(await other.section(line), failed)
  assert.deepEqual(await client.section(line), failed)
  assert.equal((await open()).snapshot.sections[1].title, "From here")
})

test("unmodified server properties follow new snapshots and previous overrides stay scoped to their owners", async (t) => {
  const { sync, owner, open, pages, send } = await sample(t)
  await send("assign", { workspace: "workspace", key: second })
  await send("rename", { key: first, title: "My local name" })
  sync.entries[0].value.name = "Synced rename"
  sync.entries.push(entry("section:third", "Elsewhere", "15"))
  const updated = (await open()).snapshot
  assert.deepEqual(
    updated.sections.map((g) => g.title),
    ["My local name", "Elsewhere", "Synced rename"]
  )
  assert.equal(updated.workspaces[0].section, second)
  owner.createdAt = "different"
  assert.equal((await open()).snapshot.workspaces[0].section, first)
  pages.get("/v1/info").machineId = "replacement"
  assert.equal((await open()).snapshot.sections[0].title, "Alpha")
})

test("invalid edits, stale selections and replaced workspaces are refused without writes", async (t) => {
  const { client, owner, root, send } = await sample(t)
  const move = { key: "list", workspace: "workspace", anchor: "another" }
  for (const [action, values] of [
    ["up", { key: first }],
    ["down", { key: second }],
    ["remove", { key: first }],
    ["rename", { key: second, title: "  " }],
    ["rename", { key: first, title: "a\nb" }],
    ["create", { title: "x".repeat(129) }],
    ["create", { title: "ok", extra: "unknown" }],
    ["create", { title: "ok", key: first }],
    ["delete", { key: "list" }],
    ["delete", { key: "section:absent" }],
    ["assign", { key: "list", workspace: "absent" }],
    ["assign", { key: "pinned", workspace: "workspace" }],
    ["assign", { key: second }],
    ["down", { key: first, workspace: "workspace" }],
    ["down", { key: first, anchor: second }],
    ["assign", move],
    ["assign", { ...move, anchor: null }],
    ["create", { title: "Title", anchor: first }],
    ["before", { key: second }],
    ["before", { key: second, anchor: "" }],
    ["before", { key: second, anchor: first, title: " " }],
    ["after", { key: first, anchor: first }],
    ["after", { key: first, anchor: "list" }],
    ["after", { key: "list", anchor: first }],
    ["after", { key: first, anchor: "section:absent" }],
    ["after", { key: "section:absent", anchor: first }],
    ["after", { ...move, title: "Title" }],
    ["before", { ...move, title: undefined }],
    ["before", { ...move, extra: "" }],
    ["before", { ...move, workspace: "" }],
    ["before", { ...move, workspace: "absent" }],
    ["before", { ...move, key: second }],
    ["before", { ...move, key: "pinned" }],
    ...[undefined, null, 42, [], {}, "", "another ", "absent", "workspace", first].map((anchor) => [
      "after",
      { ...move, anchor }
    ])
  ])
    assert.deepEqual(await send(action, values), failed)
  assert.deepEqual(await client.section("@section:{"), failed)
  const revision = client.snapshot.section_revision
  const packet = JSON.stringify({ ...move, action: "after", title: "", revision })
  const duplicate = '@section:{"anchor":"absent",' + packet.slice(1)
  assert.deepEqual(await client.section(duplicate), failed)
  owner.createdAt = "changed"
  assert.deepEqual(await send("create", { title: "Stale", workspace: owner.id }), failed)
  assert.deepEqual(await send("assign", { key: second, workspace: owner.id }), failed)
  assert.equal(existsSync(join(root, "tmp", "blood", "profile")), false)
})
