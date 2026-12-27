import assert from "node:assert/strict"
import { test } from "node:test"

import { later, sessionId } from "./delivery-fixture.mjs"
import { frameData } from "./frame.mjs"
import { openTab, selectedTab } from "./launch-tab.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const tab = "archive:pane"
const options = { worktree: true, tab, size: "1280x820", scale: "1" }

async function archive(t, mode = {}) {
  const { pages, root, detail, prompts } = await localServer(t)
  const nav = pages.get("/v1/navigation")
  const ended = { isArchived: true, archivedAt: later }
  for (const row of [nav.workspaces[0], nav.sessions[0], detail.session]) Object.assign(row, ended)
  nav.panes.push({
    id: "terminal",
    providerId: "codevisor",
    paneType: "terminal",
    workspaceId: "workspace",
    resourceKind: "terminal",
    resourceId: "process"
  })
  const client = await worktree(root, mode)
  t.after(() => client.close())
  return { client, nav, pages, prompts }
}

test("archived history remains a separate text-only destination even with live writes enabled", async (t) => {
  const { client, nav, prompts } = await archive(t, { live: true })
  const { snapshot, open } = client
  assert.equal(snapshot.workspaces.length, 1)
  const [row] = snapshot.workspaces
  assert.equal(row.archive_rank, 1)
  assert.equal(row.archived, true)
  assert.ok(!row.pinnable && !row.rename && !row.home.folder)
  assert.deepEqual(
    row.tabs.map((p) => p.kind),
    ["terminal"]
  )
  const page = await openTab(selectedTab(options, snapshot), open)
  assert.deepEqual(
    page.lines.map((line) => line.text),
    ["private prompt", "private reply"]
  )
  assert.deepEqual(Object.keys(page).toSorted(), ["lines", "ok", "route"])
  assert.doesNotMatch(JSON.stringify(page), /private-account|native-thread|checkout|work:/)
  await assert.rejects(open(sessionId))
  await assert.rejects(open("archive:" + sessionId))
  await assert.rejects(open("archive:other"))
  nav.workspaces[0].isArchived = false
  await assert.rejects(open(tab))
  await assert.rejects(open("archive:terminal"))
  assert.deepEqual(prompts, [])
})

test("archive frame opens the exact selected pane without a session lookup for ended terminals", async (t) => {
  const { client, pages } = await archive(t, { frame: {} })
  pages.delete("/v1/sessions/" + sessionId)
  const { page } = await frameData(
    { ...options, worktree: [true], tab: "archive:terminal" },
    client.snapshot,
    client.open
  )
  assert.deepEqual(page, { route: "archive:terminal", ok: true, lines: [] })
  pages.get("/v1/info").machineId = "replacement"
  await assert.rejects(client.open(page.route), /machine changed/i)
})

test("archive launches require a single prefixed route under an archived workspace", () => {
  const home = { id: tab, kind: "chat" }
  const row = { archived: true, home, tabs: [] }
  for (const workspaces of [
    [{ ...row, archived: false }],
    [row, row],
    [{ ...row, tabs: [home] }],
    [{ ...row, home: { ...home, kind: "file" } }]
  ]) {
    assert.throws(() => selectedTab(options, { workspaces }))
  }
  assert.throws(() =>
    selectedTab({ ...options, tab: "plain" }, { workspaces: [{ ...row, home: { id: "plain" } }] })
  )
  assert.throws(
    () => selectedTab({ ...options, attachment: ["abc"] }, { workspaces: [row] }),
    /composer/
  )
  for (const kind of ["chat", "empty-chat", "terminal", "closed", "empty-tab"]) {
    const target = { ...home, kind }
    assert.equal(selectedTab(options, { workspaces: [{ ...row, home: target }] }), target)
  }
})

test("conflicting archive controls fail before opening a tab or consuming a draft", async () => {
  const row = { archived: true, home: { id: tab, kind: "chat" }, tabs: [] }
  const reads = []
  const input = {
    get isTTY() {
      reads.push("stdin")
      return true
    }
  }
  for (const flag of [
    "draft-stdin",
    "inspector",
    "info",
    "rename",
    "palette",
    "preview",
    "worked",
    "harness",
    "attachment",
    "bots",
    "follow",
    "above-bottom",
    "lightbox"
  ]) {
    await assert.rejects(
      frameData(
        { ...options, [flag]: true },
        { workspaces: [row] },
        (route) => reads.push(route),
        input
      ),
      /read-only archived tab/
    )
  }
  assert.deepEqual(reads, [])
})
