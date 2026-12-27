import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, rmdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { chat, later, sessionId } from "./delivery-fixture.mjs"
import { frameData } from "./frame.mjs"
import { readDetails } from "./info-panel.mjs"
import { Inspector } from "./inspector.mjs"
import { projectNavigation } from "./workspaces.mjs"

const info = { id: "local", name: "Studio", icon: "macstudio" }
const frame = { worktree: true, tab: sessionId, info: [true], size: "1280x820", scale: "1" }

function workspace(folder) {
  const { navigation } = chat(folder)
  const view = projectNavigation(info, navigation)
  const inspector = new Inspector(view.workspaces, view.routes)
  const root = view.workspaces[0].home.folder
  const route = "info:" + root
  const requests = []
  async function open(id = route, duringSize = () => {}) {
    if (id === sessionId) return { ok: true, route: id, lines: [] }
    return readDetails(id, inspector, info, async (path) => {
      requests.push(path)
      if (path === "navigation") return structuredClone(navigation)
      if (path !== "workspaces/workspace/size") throw new Error("Unexpected workspace")
      duringSize(navigation)
      return { bytes: 16384 }
    })
  }
  return { navigation, view, inspector, root, route, requests, open }
}

test("Info resolves the open pane to its workspace and confirms the current name before exposing it", async () => {
  const { open, route, requests } = workspace()
  const result = await open(route, (nav) => {
    nav.projects[0].name = "Updated project"
  })
  assert.deepEqual(result, {
    ok: true,
    route,
    details: { project: "Updated project", branch: "", worktree: "", size: "16 kB" }
  })
  assert.deepEqual(requests, ["navigation", "workspaces/workspace/size", "navigation"])
})

test("Info only accepts a root issued for the same checkout, workspace and machine", async (t) => {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-info-")))
  t.after(() => rmdirSync(path))
  const { open, inspector, root, navigation, requests } = workspace(path)
  const child = inspector.reply(root, {
    path,
    entries: [{ name: "child", path: join(path, "child"), isDirectory: true }]
  }).entries[0]
  await assert.rejects(open("info:" + child.id))
  await assert.rejects(open("info:tree:423"))
  navigation.workspaces[0].serverId = "other"
  await assert.rejects(open())
  assert.deepEqual(requests, ["navigation", "navigation", "navigation"])
})

test("a late size response cannot reopen a removed, retired or reassigned checkout", async () => {
  for (const change of [
    (nav) => {
      nav.projects[0].createdAt = later
    },
    (nav) => {
      nav.checkouts[0].createdAt = later
    },
    (nav) => {
      nav.checkouts[0].retiredAt = later
    },
    (nav) => {
      nav.workspaces[0].isArchived = true
    },
    (nav) => {
      nav.panes = []
    },
    (nav) => {
      nav.sessions[0].workspaceId = "different"
    }
  ]) {
    const { open, route } = workspace()
    await assert.rejects(open(route, change))
  }
})

test("worktree frames load the Info response separately from the selected chat", async () => {
  const { open, view, requests, route } = workspace()
  const data = await frameData(frame, view, open)
  assert.equal(data.page.route, sessionId)
  assert.equal(data.info.route, route)
  assert.equal(data.info.details.project, "Project")
  assert.equal(data.folder, undefined)
  assert.equal(requests.length, 3)
})

test("Info frames reject hidden, ambiguous or mismatched content", async () => {
  const { view, open } = workspace()
  for (const flags of [
    { tab: undefined },
    { worktree: false },
    { info: [true, true] },
    { inspector: true },
    { lightbox: [true] },
    { "sidebar-drawer": [true], size: "600x440" }
  ])
    await assert.rejects(frameData({ ...frame, ...flags }, view, open), /--info/)
  const response = await open()
  for (const invalid of [{ ok: false }, { route: "info:tree:9" }, { details: {} }]) {
    const read = (id) => (id === sessionId ? open(id) : { ...response, ...invalid })
    await assert.rejects(frameData(frame, view, read), /details/)
  }
})
