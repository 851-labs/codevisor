import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { newBotMask, pageArt } from "./artwork.mjs"
import { projectNavigation } from "./worktree.mjs"

const page = {
  id: "page",
  workspaceId: "ws",
  providerId: "codevisor",
  paneType: "browser",
  position: "a",
  title: "Reference",
  metadata: JSON.stringify({ url: "https://example.org:8081/private?token=secret#fragment" })
}
const shell = {
  id: "shell",
  workspaceId: "ws",
  providerId: "codevisor",
  paneType: "terminal",
  resourceKind: "terminal",
  resourceId: "private-key",
  title: "Build",
  liveTitle: "private-process",
  terminalActivity: "done",
  position: "b"
}

function project(...panes) {
  return projectNavigation(
    { id: "local" },
    {
      projects: [{ id: "repo", name: "Test" }],
      workspaces: [{ id: "ws", projectId: "repo", serverId: "local", isArchived: false }],
      panes
    }
  )
}

test("native page and terminal summaries preserve order without creating chat routes", () => {
  const { routes, workspaces } = project(shell, page)
  assert.deepEqual(workspaces[0].tabs, [
    { id: "browser:page", kind: "browser", title: "Reference", detail: "https://example.org:8081" },
    { id: "terminal:shell", kind: "terminal", title: "Build", detail: "done" }
  ])
  assert.equal(routes.size, 0)
  assert.doesNotMatch(JSON.stringify(workspaces), /secret|private|fragment/)
})

test("embedded panes respect provider, ownership, attach-only and duplicate boundaries", () => {
  for (const tab of [page, shell]) {
    for (const patch of [
      { providerId: "other" },
      { resourceServerId: "guest" },
      { workspaceId: "missing" },
      { resourceKind: "session" }
    ]) {
      assert.deepEqual(project({ ...tab, ...patch }).workspaces[0].tabs, [])
    }
    assert.deepEqual(project(tab, { ...tab, id: tab.id.toUpperCase() }).workspaces[0].tabs, [])
  }
  for (const metadata of ['{"attachOnly":true}', "{"]) {
    assert.deepEqual(project({ ...shell, metadata }).workspaces[0].tabs, [])
  }
  for (const url of ["file:///private", "https://user:pass@example.org", "data:text/plain,x"]) {
    const tab = project({ ...page, metadata: JSON.stringify({ url }) }).workspaces[0].tabs[0]
    assert.equal(tab.detail, "")
  }
})

test("stored page artwork is bounded, checked and shared by identical references", async () => {
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const png = await sharp({ create: { width: 12, height: 12, channels: 3, background: "#ff0000" } })
    .png()
    .toBuffer()
  const hash = createHash("sha256").update(png).digest("hex")
  const panes = [hash, hash, "0".repeat(64), "../x"].map((favicon, i) => ({
    ...page,
    id: "p" + i,
    metadata: JSON.stringify({ favicon })
  }))
  const { workspaces } = project(...panes)
  const calls = []
  const art = await pageArt(workspaces, async (reference) => {
    calls.push(reference)
    return { favicon: png.toString("base64") }
  })
  assert.deepEqual(calls, [hash, "0".repeat(64)])
  assert.equal(art.length, 1)
  assert.equal(art[0].length, 4096)
  assert.deepEqual(
    workspaces[0].tabs.map((t) => t.art ?? 0),
    [1, 1, 0, 0]
  )
  assert.ok(!JSON.stringify(workspaces).includes(hash))
})

test("the New Bot mask keeps the mascot outline and cuts the plus out of its badge", async () => {
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const mask = await newBotMask(sharp, fileURLToPath(new URL("../../", import.meta.url)))
  const side = 36
  const alpha = (x, y) => mask[y * side + x]
  assert.equal(mask.length, side * side)
  assert.equal(alpha(0, 0), 0)
  assert.equal(alpha(3, 21), 255)
  assert.equal(alpha(26, 8), 0)
  assert.equal(alpha(26, 5), 0)
  assert.equal(alpha(29, 8), 0)
  assert.equal(alpha(30, 12), 255)
  assert.equal(alpha(24, 17), 0)
})
