import assert from "node:assert/strict"
import { writeFile, rename, link } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"

import { createdAt, sessionId } from "./delivery-fixture.mjs"
import { parseFrameArgs } from "./dev-settings.mjs"
import { frameData, frameOptions, frameWorktree } from "./frame.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { workspaceResponse } from "./picture-wire.mjs"
import { worktree } from "./worktree.mjs"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const paneId = "c73e31d3-fcb9-48ea-94fc-458991e6c746"
const route = "file:" + paneId
const filename = "Cloud #1 日本語.png"
const prefix = "@workspace-picture:"
const base = ["--worktree", "--tab", route]
const open = ["--open-image", filename]
const pixels = Buffer.from([11, 45, 176, 228, 49, 121, 66, 255])

function plan(...args) {
  const parsed = parseFrameArgs({ args, options: frameOptions })
  return frameWorktree(parsed.values, parsed.tokens).frame
}

async function sample(t, registered = false) {
  const routes = {}
  const { root, pages, files, prompts } = await localServer(t, { routes })
  const bytes = await sharp(pixels, { raw: { width: 2, height: 1, channels: 4 } })
    .png()
    .toBuffer()
  const path = join(root, filename)
  const anchor = join(root, "Guide.md")
  await writeFile(path, bytes)
  await writeFile(anchor, "# Guide")
  const nav = pages.get("/v1/navigation")
  const pane = {
    workspaceId: "workspace",
    providerId: "codevisor",
    paneType: "file",
    resourceKind: "file",
    createdAt,
    id: paneId,
    resourceId: registered ? path : anchor
  }
  nav.panes.push(pane)
  const server = { root, nav, pane, path, anchor, pages, downloads: 0 }
  routes["GET /v1/fs/file?" + new URLSearchParams({ path })] = () => {
    server.downloads++
    server.change?.()
    return {
      status: 200,
      headers: { "Content-Type": "image/png", "Content-Length": bytes.length },
      bytes
    }
  }
  routes["GET /v1/fs/entries?" + new URLSearchParams({ path: root, showHidden: true })] = () => ({
    status: 200,
    body: { path: root, entries: [{ path, name: filename, isDirectory: false }] }
  })
  t.after(() => {
    assert.deepEqual(files, [])
    assert.deepEqual(prompts, [])
  })
  return server
}

async function connect(t, fixture, frame) {
  const client = await worktree(fixture.root, { frame })
  t.after(() => client.close())
  if (frame) assert.equal(client.video, undefined)
  return client
}

test("image capture accepts a single visible sibling name and the display options", () => {
  const frame = plan(
    ...base,
    ...open,
    "--size",
    "980x670",
    "--inspector",
    "--no-build",
    "--dark",
    "--scale",
    "2"
  )
  assert.deepEqual(frame["open-image"], [filename])
  assert.equal(frame.tab, route)
  assert.equal(frame.inspector, true)
})

test("image capture refuses non-file targets, conflicting modes and duplicate flags", () => {
  for (const args of [
    [...open],
    ["--worktree", ...open],
    ["--worktree", "--tab", sessionId, ...open],
    ["--worktree", "--tab", "file:invalid", ...open],
    [...base, ...open, ...open],
    [...base, ...open, "--tab", route],
    [...base, ...open, "--worktree"],
    ...["--preview", "--tools", "--find-stdin", "--models", "--palette", "--go-to-line"].map(
      (flag) => [...base, ...open, flag]
    ),
    [...base, ...open, "--split-with", route]
  ])
    assert.throws(() => plan(...args), undefined, args.join(" "))
})

test("the name cannot pick a directory, hidden or injected path, URL, or unrelated format", () => {
  for (const name of [
    "../image.png",
    "nested/img.jpg",
    "~\\img.webp",
    "/image.jpg",
    "a:b.jpeg",
    "https://host/image.png",
    ".profile.png",
    "x.png ",
    ".png",
    "a.jpg\n.png",
    "a.svg",
    "a.gif",
    "x".repeat(252) + ".jpg"
  ])
    assert.throws(() => plan(...base, "--open-image", name), undefined, name)
})

for (const registered of [false, true]) {
  const type = registered ? "registered pane" : "temporary inspector item"
  test("image frame uses verified pixels for a " + type, async (t) => {
    const fixture = await sample(t, registered)
    const frame = plan(...base, ...(registered ? [] : open), "--inspector")
    const client = await connect(t, fixture, frame)
    assert.equal(fixture.downloads, 0)
    const { image, ...payload } = await frameData(frame, client.snapshot, client.open)
    const tab = client.snapshot.workspaces[0].tabs.find((row) => row.raster)
    assert.equal(tab.title, filename)
    if (registered) assert.equal(tab.id, route)
    else {
      assert.equal(tab.temporary, true)
      assert.match(tab.id, /^preview:\d+$/)
    }
    assert.deepEqual(payload.page, { route: tab.id, ok: true })
    assert.equal(payload.folder.entries[0].id, tab.id)
    assert.equal(JSON.stringify(payload).includes(fixture.root), false)
    assert.equal(JSON.stringify(payload).includes('"pixels"'), false)
    assert.deepEqual(image, { width: 2, height: 1, pixels })
    await client.verify()
    assert.equal(fixture.downloads, 1)
    await rename(fixture.path, fixture.path + ".old")
    await writeFile(fixture.path, "replaced")
    await assert.rejects(client.verify())
  })

  test("interactive " + type + " uses a binary reply only on demand", async (t) => {
    const fixture = await sample(t, registered)
    const client = await connect(t, fixture)
    const folder = await client.open(client.snapshot.workspaces[0].tabs[0].folder)
    const [item] = folder.entries
    assert.equal(item.raster, true)
    assert.equal(fixture.downloads, 0)
    const packet = Buffer.concat(await workspaceResponse(prefix + item.id, client.open))
    assert.deepEqual(
      packet.subarray(0, -36),
      Buffer.concat([Buffer.from([0, 2, 0, 1]), pixels, Buffer.of(0)])
    )
    assert.match(
      packet.subarray(-36).toString("ascii"),
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
    )
    assert.equal(fixture.downloads, 1)
    fixture.nav.checkouts[0].retiredAt = createdAt
    assert.deepEqual(await workspaceResponse(prefix + item.id, client.open), [Buffer.alloc(4)])
    assert.equal(fixture.downloads, 1)
  })
}

test("an ownership change while fetching a file prevents the preview from being published", async (t) => {
  const fixture = await sample(t, true)
  const client = await connect(t, fixture)
  fixture.change = () => {
    fixture.pane.resourceId = fixture.anchor
  }
  assert.deepEqual(await workspaceResponse(prefix + route, client.open), [Buffer.alloc(4)])
  assert.equal(fixture.downloads, 1)
})

test("a replaced machine or a duplicate checkout is rejected before download", async (t) => {
  const fixture = await sample(t, true)
  const client = await connect(t, fixture)
  fixture.nav.checkouts.push({ ...fixture.nav.checkouts[0], id: "duplicate" })
  await assert.rejects(client.open(prefix + route))
  fixture.nav.checkouts.pop()
  fixture.pages.get("/v1/info").machineId = "replaced"
  await assert.rejects(client.open(prefix + route))
  assert.equal(fixture.downloads, 0)
})

test("a frame also rechecks the sibling anchor before publication", async (t) => {
  const fixture = await sample(t)
  const frame = plan(...base, ...open)
  const client = await connect(t, fixture, frame)
  await frameData(frame, client.snapshot, client.open)
  await link(fixture.anchor, fixture.anchor + ".other")
  await assert.rejects(client.verify())
})

test("unknown, overlong or malformed picture routes cannot read bytes", async (t) => {
  const fixture = await sample(t)
  const client = await connect(t, fixture)
  for (const key of [
    "preview:404",
    "preview:1/../2",
    "file:other",
    "preview:00001",
    "tree:0",
    fixture.path,
    route,
    sessionId
  ]) {
    assert.deepEqual(await workspaceResponse(prefix + key, client.open), [Buffer.alloc(4)])
  }
  assert.equal(fixture.downloads, 0)
})
