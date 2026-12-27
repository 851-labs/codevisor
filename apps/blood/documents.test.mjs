import assert from "node:assert/strict"
import { linkSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { filePalette } from "./artwork.mjs"
import {
  documentReply,
  documentRequest,
  documentRoute,
  documentTab,
  textFile
} from "./documents.mjs"
import { groupedWorkspaces } from "./sections.mjs"
import { projectNavigation, verifyTab } from "./worktree.mjs"

const workspace = {
  id: "w",
  serverId: "machine",
  projectId: "p",
  createdAt: "start",
  isArchived: false,
  name: "One"
}
const checkout = {
  id: "root",
  serverId: "machine",
  projectId: "p",
  path: resolve("sample"),
  createdAt: "today"
}
const path = join(checkout.path, "one", "A file & #.md")
const pane = {
  id: "a",
  workspaceId: "w",
  resourceId: path,
  resourceKind: "file",
  paneType: "file",
  providerId: "codevisor",
  createdAt: "first"
}

test("file-only workspaces retain pane order, with no paths or contents in the UI snapshot", async () => {
  const { routes, ...snapshot } = projectNavigation(
    { id: "machine" },
    {
      workspaces: [{ ...workspace, defaultCheckoutId: "other" }],
      projects: [{ id: "p", name: "Sample" }],
      checkouts: [checkout, { ...checkout, id: "other", path: resolve("alt") }],
      panes: [
        { ...pane, id: "b", resourceId: join(checkout.path, "Beta.txt"), position: "c" },
        { ...pane, checkoutId: "other", position: "b" }
      ]
    }
  )
  const view = snapshot.workspaces[0]
  assert.equal(view.home, null)
  assert.deepEqual(
    view.tabs.map((t) => t.title),
    ["A file & #.md", "Beta.txt"]
  )
  assert.equal(routes.get(view.tabs[0].id).checkout, "root")
  assert.equal(JSON.stringify(snapshot).includes(checkout.path), false)
  const repo = fileURLToPath(new URL("../../", import.meta.url))
  const { files: icons, darkFiles, decorate } = await filePalette(repo, snapshot.workspaces)
  assert.equal(icons[view.tabs[0].art - 1].length, 1024)
  const entries = ["Other.md", "Main.rs", "Mark.png", "Playback.mp4"].map((title) => ({
    kind: "file",
    title
  }))
  decorate(entries)
  assert.equal(entries[0].art, view.tabs[0].art)
  assert.equal(new Set(entries.map((e) => e.art)).size, 4)
  for (const entry of entries) assert.ok(icons[entry.art - 1].length)
  assert.equal(icons.length, darkFiles.length)
  const rust = entries[1].art - 1
  assert.equal(darkFiles[rust].length, 4096)
  assert.notDeepEqual(icons[rust], darkFiles[rust])
  assert.deepEqual(darkFiles[entries[0].art - 1], [])
})

test("3D model files use the cube in tabs and Files even when the catalog has artwork", async () => {
  const repo = fileURLToPath(new URL("../../", import.meta.url))
  const tabs = [
    "glb",
    "GLTF",
    "obj",
    "stl",
    "Ply",
    "fbx",
    "usd",
    "usda",
    "usdc",
    "usdz",
    "3mf"
  ].map((ext) => ({
    kind: "file",
    title: "Sample.v2." + ext
  }))
  const { decorate } = await filePalette(repo, [{ tabs }])
  for (const tab of tabs) {
    assert.equal(tab.model_file, true)
    assert.equal(tab.art, undefined)
  }
  const entries = [
    { kind: "file", title: "Nested.obj", art: 1 },
    { kind: "file", title: "Scene.obj.rs" },
    { kind: "folder", title: "Models.obj" }
  ]
  decorate(entries)
  assert.equal(entries[0].model_file, true)
  assert.equal(entries[0].art, undefined)
  assert.equal(entries[1].model_file, false)
  assert.ok(entries[1].art)
  assert.equal(entries[2].model_file, undefined)
})

test("the exact path must be local to one registered project checkout", () => {
  for (const change of [
    { resourceId: resolve("sample-other", "doc.txt") },
    { resourceId: "file.txt" },
    { resourceId: join(checkout.path, "a") + "/../Z" },
    { resourceServerId: "guest" },
    { checkoutId: "" },
    { providerId: "plugin" },
    { resourceKind: "session" },
    { workspaceId: "different" },
    { createdAt: null }
  ]) {
    assert.equal(documentRoute({ ...pane, ...change }, workspace, [checkout]), undefined)
  }
  for (const options of [
    [{ ...checkout, retiredAt: "retired" }],
    [{ ...checkout, retiredAt: "" }],
    [{ ...checkout, projectId: "guest" }],
    [{ ...checkout, serverId: "guest" }],
    [checkout, { ...checkout, id: "twin" }]
  ]) {
    assert.equal(documentRoute(pane, workspace, options), undefined)
  }
})

test("only a verified workspace default can differ from the containing checkout", () => {
  const main = { ...checkout, id: "main", path: resolve("main"), createdAt: "earlier" }
  const owner = { ...workspace, defaultCheckoutId: main.id }
  const file = { ...pane, checkoutId: main.id, resourceId: join(checkout.path, "Alpha.md") }
  const route = documentRoute(file, owner, [main, checkout])
  assert.equal(route.checkout, checkout.id)
  assert.equal(route.root, checkout.path)
  assert.equal(route.checkoutCreated, checkout.createdAt)

  for (const rows of [
    [checkout],
    [checkout, { ...main, retiredAt: "retired" }],
    [checkout, { ...main, serverId: "guest" }],
    [checkout, { ...main, projectId: "guest" }],
    [checkout, { ...main, createdAt: null }],
    [checkout, { ...main, path: "relative" }],
    [checkout, main, { ...main, path: resolve("alt") }],
    [checkout, main, { ...main, id: "twin" }],
    [checkout, main, { ...checkout, path: resolve("alt") }]
  ])
    assert.equal(documentRoute(file, owner, rows), undefined)

  const other = { ...checkout, id: "other", path: resolve("alt") }
  const rows = [main, checkout, other]
  const explicit = { ...file, checkoutId: checkout.id }
  assert.equal(documentRoute(explicit, owner, rows).checkout, checkout.id)
  assert.equal(documentRoute({ ...file, checkoutId: other.id }, owner, rows), undefined)
  assert.equal(documentRoute(file, { ...owner, rootDirectory: other.path }, rows), undefined)
})

test("the innermost checkout owns a file whose pane inherited the outer default", () => {
  const nested = { ...checkout, id: "inner", path: join(checkout.path, "one") }
  const checkouts = [checkout, nested]
  const file = { ...pane, checkoutId: checkout.id, resourceId: join(nested.path, "Nested.md") }
  const owner = { ...workspace, defaultCheckoutId: checkout.id, rootDirectory: checkout.path }
  const route = documentRoute(file, owner, checkouts)
  assert.equal(route.checkout, "inner")
  assert.equal(route.root, nested.path)
  assert.equal(documentRoute(file, workspace, checkouts), undefined)
  const foreign = { ...nested, projectId: "other" }
  assert.equal(documentRoute(file, owner, [checkout, foreign]), undefined)

  assert.equal(documentRoute(pane, workspace, checkouts).checkout, "inner")
  verifyTab(route, { ...route })
  for (const key of Object.keys(route))
    assert.throws(() => verifyTab(route, { ...route, [key]: "replaced" }))
  assert.throws(() => verifyTab(route, undefined))
})

test("textFile recognizes supported extensions and special basenames", () => {
  for (const name of ["App.test.MJS", "Read #1 & 2%.md", "README", "Makefile", ".GitIgnore"])
    assert.equal(textFile(name), true, name)

  for (const name of [
    null,
    "",
    "unknown",
    "README.pdf",
    "notes.md.zip",
    "docs/notes.txt",
    "docs\\notes.txt",
    "bad\nname.txt"
  ])
    assert.equal(textFile(name), false, String(name))
})

test("a request encodes the selected path and refuses links and non-text formats", (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-file-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const route = { root, path: join(root, "Read #1 & 2%.md") }
  writeFileSync(route.path, "A")
  const url = new URL(documentRequest(route), "http://localhost/")
  assert.deepEqual([...url.searchParams], [["path", route.path]])
  const pdf = { root, path: join(root, "Manual.PDF") }
  assert.equal(documentTab(pdf).unsupported, true)
  assert.equal(documentTab({ path: join(root, "README") }).unsupported, undefined)
  writeFileSync(pdf.path, "%PDF-1.0")
  assert.throws(() => documentRequest(pdf), /Unsupported/)
  const other = join(root, "linked.md")
  symlinkSync(route.path, other)
  assert.throws(() => documentRequest({ root, path: other }))
  linkSync(route.path, join(root, "second.md"))
  assert.throws(() => documentRequest(route))
})

test("read only bounded text from the exact path", () => {
  const route = { id: "file:a", path }
  assert.deepEqual(documentReply(route, { path, content: "λ\r\n" }), {
    route: "file:a",
    ok: true,
    document: "λ\n"
  })
  assert.throws(() => documentReply({ id: route.id }, { content: "missing path" }))
  assert.throws(() => documentReply(route, { path: "other", content: "wrong" }))
  for (const content of ["a\0b", null, "%PDF-1.1", "λ".repeat(65537), "\n".repeat(2000)])
    assert.throws(() => documentReply(route, { path, content }))
})

test("only current section memberships group rows and the original order survives within a section", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }]
  const timestamp = { wallMs: 5, counter: 1, deviceId: "e" }
  const section = { key: "section:home", timestamp, value: { name: "Home", position: "bf8" } }
  const member = { key: "member:b", timestamp, value: { section: "home" } }
  const group = (extra) =>
    groupedWorkspaces(rows, {
      namespace: "workspace-sections",
      entries: [...extra, section, member, { ...member, key: "member:c" }]
    })
  assert.deepEqual(group([]), [
    { id: "b", section: "section:home", heading: "Home" },
    { id: "c", section: "section:home" },
    { id: "a", section: "list", heading: "Workspaces" }
  ])
  assert.deepEqual(
    group([{ ...section, deleted: true, timestamp: { ...timestamp, deviceId: "f" } }]),
    groupedWorkspaces(rows, null)
  )
  assert.deepEqual(group([{ ...member, deleted: true, timestamp: { ...timestamp, counter: 2 } }]), [
    { id: "c", section: "section:home", heading: "Home" },
    { id: "a", section: "list", heading: "Workspaces" },
    { id: "b", section: "list" }
  ])
})

test("an ambiguous nested checkout never falls through to a different checkout", () => {
  const nested = { ...checkout, id: "nested", path: join(checkout.path, "one") }
  for (const invalid of [
    [nested, { ...nested, id: "NESTED", path: resolve("duplicate") }],
    [{ ...nested, id: "invalid id" }]
  ]) {
    const { routes } = projectNavigation(
      { id: "machine" },
      {
        workspaces: [workspace],
        projects: [{ id: "p", name: "Sample" }],
        checkouts: [checkout, ...invalid],
        panes: [pane]
      }
    )
    assert.equal(routes.has("file:a"), false)
  }
})
