import assert from "node:assert/strict"
import { rename, utimes, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"

import { createdAt, later } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const paneId = "d47f1ba3-e7aa-442a-9503-605b17a323bb"
const tab = "file:" + paneId
const prefix = "@workspace-picture:"
const registered = prefix + tab
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const pixels = Buffer.from([20, 65, 197, 158])

function jpeg(orientation) {
  const create = { width: 4096, height: 4, channels: 3, background: "#1843ae" }
  return sharp({ create }).withMetadata({ orientation }).jpeg().toBuffer()
}

async function sample(t) {
  const routes = {}
  const { root, pages, files, prompts } = await localServer(t, { routes })
  const entries = []
  async function image(name, bytes, type) {
    const path = join(root, name)
    await writeFile(path, bytes)
    entries.push({ path, name, isDirectory: false })
    const headers = { "Content-Type": type, "Content-Length": bytes.length }
    const item = { path, name, bytes, downloads: 0, response: { status: 200, headers, bytes } }
    routes["GET /v1/fs/file?" + new URLSearchParams({ path })] = () => {
      item.downloads++
      item.onDownload?.()
      return item.response
    }
    return item
  }

  const file = await image("Portrait #1 日本語.jpg", await jpeg(6), "image/jpeg")
  const navigation = pages.get("/v1/navigation")
  const pane = {
    id: paneId,
    workspaceId: "workspace",
    providerId: "codevisor",
    paneType: "file",
    resourceKind: "file",
    resourceId: file.path,
    createdAt
  }
  navigation.panes.push(pane)
  routes["GET /v1/fs/entries?" + new URLSearchParams({ path: root, showHidden: true })] = () => ({
    status: 200,
    body: { path: root, entries }
  })

  async function preview(name = "Peer.png") {
    const raw = { width: 1, height: 1, channels: 4 }
    const bytes = await sharp(pixels, { raw }).png().toBuffer()
    return image(name, bytes, "image/png")
  }

  t.after(() => {
    assert.deepEqual(files, [])
    assert.deepEqual(prompts, [])
  })
  return { root, file, navigation, pages, preview }
}

async function connect(t, fixture, options) {
  const client = await worktree(fixture.root, options)
  t.after(() => client.close())
  return client
}

async function previewRoute(client, item) {
  const folder = await client.open(client.snapshot.workspaces[0].home.folder)
  const entry = folder.entries.find((row) => row.title === item.name)
  assert.match(entry.id, /^preview:\d+$/)
  return prefix + entry.id
}

function denied(client, key, reason) {
  return assert.rejects(
    client.workspaceOriginal(key),
    (error) => {
      assert.equal(error.constructor, Error)
      assert.equal(error.message, "Image unavailable")
      assert.equal(error.path, undefined)
      assert.equal(error.cause, undefined)
      return true
    },
    reason
  )
}

test("both panes can reread their own encoded originals without fetching them while browsing", async (t) => {
  const fixture = await sample(t)
  const { file } = fixture
  const peer = await fixture.preview()
  const client = await connect(t, fixture)
  const route = await previewRoute(client, peer)
  assert.equal(file.downloads + peer.downloads, 0)

  const first = await client.open(registered)
  const { exportKey, ...picture } = await client.open(route)
  assert.equal(first.width, 2)
  assert.equal(first.height, 2048)
  assert.deepEqual(picture, { width: 1, height: 1, pixels })
  assert.match(first.exportKey, uuid)
  assert.match(exportKey, uuid)
  assert.notEqual(first.exportKey, exportKey)
  assert.equal(file.downloads, 1)
  assert.equal(peer.downloads, 1)

  const bytes = await client.workspaceOriginal(first.exportKey)
  assert.ok(Buffer.isBuffer(bytes))
  assert.deepEqual(bytes, file.bytes)
  bytes.fill(0)
  assert.deepEqual(await client.workspaceOriginal(exportKey), peer.bytes)
  assert.deepEqual(await client.workspaceOriginal(first.exportKey), file.bytes)
  assert.equal(file.downloads, 3)
  assert.equal(peer.downloads, 2)
})

test("live image refresh retires its old key and keeps the peer until a third image opens", async (t) => {
  const fixture = await sample(t)
  const peer = await fixture.preview()
  const third = await fixture.preview("Third.png")
  const client = await connect(t, fixture, { live: true })
  const first = await client.open(registered)
  const second = await client.open(await previewRoute(client, peer))
  const refreshed = await client.open(registered)
  assert.notEqual(first.exportKey, refreshed.exportKey)
  await denied(client, first.exportKey)
  assert.equal(fixture.file.downloads, 2)
  assert.deepEqual(await client.workspaceOriginal(second.exportKey), peer.bytes)

  const next = await client.open(await previewRoute(client, third))
  await denied(client, second.exportKey)
  assert.equal(peer.downloads, 2)
  assert.deepEqual(await client.workspaceOriginal(refreshed.exportKey), fixture.file.bytes)
  assert.deepEqual(await client.workspaceOriginal(next.exportKey), third.bytes)
})

test("only an issued key from this open reader can request original bytes", async (t) => {
  const fixture = await sample(t)
  const client = await connect(t, fixture)
  const other = await connect(t, fixture)
  const { exportKey: key } = await client.open(registered)
  const foreign = await other.open(registered)
  const forged = (key.startsWith("0") ? "1" : "0") + key.slice(1)
  for (const input of [
    undefined,
    null,
    [key],
    { key },
    "",
    tab,
    registered,
    "preview:1",
    fixture.file.path,
    "file://" + fixture.file.path,
    "https://example.invalid/image.png",
    forged,
    key + "\n",
    foreign.exportKey
  ])
    await denied(client, input)

  await assert.rejects(client.original(key))
  await Promise.all([denied(client, key), client.close()])
  await denied(client, key)
  assert.equal(fixture.file.downloads, 2)
})

test("frames expose neither a workspace original reader nor an image key", async (t) => {
  const fixture = await sample(t)
  const client = await connect(t, fixture, { frame: { tab } })
  const picture = await client.open(registered)
  assert.equal(picture.height, 2048)
  assert.equal(picture.exportKey, undefined)
  assert.equal(client.workspaceOriginal, undefined)
  await client.verify()
  assert.equal(fixture.file.downloads, 1)
})

test("a replacement with the same bytes and modification time cannot reuse the displayed key", async (t) => {
  const fixture = await sample(t)
  const { file } = fixture
  const time = 1_700_000_000
  await utimes(file.path, time, time)
  const client = await connect(t, fixture)
  const { exportKey } = await client.open(registered)
  await rename(file.path, file.path + ".previous")
  await writeFile(file.path, file.bytes)
  await utimes(file.path, time, time)
  await denied(client, exportKey)
  assert.equal(file.downloads, 1)

  const current = await client.open(registered)
  await utimes(file.path, time + 1, time + 1)
  await denied(client, current.exportKey)
  assert.equal(file.downloads, 2)
})

test("same-size JPEGs with identical display pixels must still match the original encoding", async (t) => {
  const fixture = await sample(t)
  const { file } = fixture
  const client = await connect(t, fixture)
  const first = await client.open(registered)
  const changed = await jpeg(8)
  assert.equal(changed.length, file.bytes.length)
  assert.notDeepEqual(changed, file.bytes)
  file.response.bytes = changed
  await denied(client, first.exportKey)
  assert.equal(file.downloads, 2)

  const second = await client.open(registered)
  assert.deepEqual(second.pixels, first.pixels)
  file.response.headers.ETag = '"stale"'
  await denied(client, second.exportKey)
  assert.equal(file.downloads, 4)
})

function invalidOwners({ projects, workspaces, checkouts, panes, eventCursor }) {
  const [project] = projects
  const [workspace] = workspaces
  const [checkout] = checkouts
  const [chat, file] = panes
  return [
    ["archived", { workspaces: [{ ...workspace, isArchived: true }] }],
    ["archive timestamp", { workspaces: [{ ...workspace, archivedAt: later }] }],
    ["recreated workspace", { workspaces: [{ ...workspace, createdAt: later }] }],
    ["recreated project", { projects: [{ ...project, createdAt: later }] }],
    ["retired", { checkouts: [{ ...checkout, retiredAt: later }] }],
    ["foreign project", { checkouts: [{ ...checkout, projectId: "another" }] }],
    ["foreign machine", { checkouts: [{ ...checkout, serverId: "other" }] }],
    ["recreated checkout", { checkouts: [{ ...checkout, createdAt: later }] }],
    ["ambiguous checkout", { checkouts: [checkout, { ...checkout, id: "duplicate" }] }],
    ["closed tab", { panes: [chat] }],
    ["moved tab", { panes: [chat, { ...file, resourceId: file.resourceId + ".jpg" }] }],
    ["foreign tab", { panes: [chat, { ...file, resourceServerId: "other" }] }],
    ["conflicting pane", { panes: [...panes, { ...file, id: "other" }] }],
    ["inactive pane", { panes: [chat, { ...file, disabled: true }] }],
    ["stale listing", { eventCursor: eventCursor - 1 }],
    ["partial listing", { deleted: [] }]
  ]
}

test("an original requires the displayed tab and its current unambiguous checkout before download", async (t) => {
  const fixture = await sample(t)
  const { file, navigation, pages } = fixture
  const client = await connect(t, fixture)
  const cases = invalidOwners(navigation)
  for (const [reason, change] of cases) {
    const { exportKey } = await client.open(registered)
    pages.set("/v1/navigation", { ...navigation, ...change })
    await denied(client, exportKey, reason)
    pages.set("/v1/navigation", navigation)
  }
  assert.equal(file.downloads, cases.length)
})

test("a preview stays bound to its inspector pane even when another tab has the same checkout", async (t) => {
  const fixture = await sample(t)
  const peer = await fixture.preview()
  const client = await connect(t, fixture)
  const route = await previewRoute(client, peer)
  const { exportKey } = await client.open(route)
  peer.onDownload = () => {
    fixture.navigation.panes[0].createdAt = later
  }
  await denied(client, exportKey)
  assert.equal(peer.downloads, 2)
  assert.equal(fixture.file.downloads, 0)
})

test("a machine change during an original read rejects that response and blocks the next download", async (t) => {
  const fixture = await sample(t)
  const { file, pages } = fixture
  const peer = await fixture.preview()
  const client = await connect(t, fixture)
  const first = await client.open(registered)
  const second = await client.open(await previewRoute(client, peer))
  file.onDownload = () => {
    pages.get("/v1/info").machineId = "replacement"
  }
  await denied(client, first.exportKey)
  await denied(client, second.exportKey)
  assert.equal(file.downloads, 2)
  assert.equal(peer.downloads, 1)
})
