import assert from "node:assert/strict"
import { test } from "node:test"

import { archiveViews, readArchive } from "./archives.mjs"
import { conversation } from "./conversation.mjs"
import {
  mirrorTranscript,
  chat,
  createdAt,
  later,
  messageId,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"

const info = { kind: "local", id: "local", machineId: "mac" }
const archived = { isArchived: true, archivedAt: later }
const route = "archive:ChatPane"
const sessionPath = "sessions/" + sessionId
const earlier = "2026-04-13T17:09:00.000Z"
const main = { id: route, title: "Research", kind: "chat", harness: "codex" }
const emptyChat = { id: route, title: "No Chat History", kind: "empty-chat" }

function fixture() {
  const page = chat("/private/project")
  setSession(page, { ...archived, title: "Research" })
  Object.assign(page.navigation.workspaces[0], archived)
  Object.assign(page.navigation.panes[0], { id: "ChatPane", position: "f" })
  return page
}

function pane(id, paneType, position, fields) {
  return {
    id,
    workspaceId: "workspace",
    providerId: "codevisor",
    paneType,
    position,
    createdAt,
    ...fields
  }
}

function reader({ navigation, detail }) {
  const reads = []
  async function get(path) {
    reads.push(path)
    if (path === "navigation") return navigation
    if (path === sessionPath) return detail
    throw new Error("Unexpected read")
  }
  return { get, reads }
}

test("the assigned main is home and the other visible panes stay in position order", () => {
  const { navigation } = fixture()
  const [chatPane] = navigation.panes
  const [session] = navigation.sessions
  navigation.sessions.push({ ...session, id: "side", agentSessionId: "second", title: "Notes" })
  navigation.panes.push(
    pane("Doc", "file", "e", {
      title: "Notes.md",
      resourceKind: "file",
      resourceId: "/private/project/Notes.md"
    }),
    pane("Browser", "browser", "b", {
      title: " Reference\npage ",
      metadata: '{"url":"https://private.invalid","favicon":"private"}'
    }),
    pane("hidden", "terminal", "a", { metadata: '{"attachOnly":true}' }),
    { ...chatPane, id: "Extra", resourceId: "side", position: "d" },
    pane("Shell", "terminal", "c", { liveTitle: "private process", resourceId: "private-key" }),
    pane("Panel", "review", "g", { title: "Review" })
  )
  const before = structuredClone(navigation)

  const { workspaces, routes } = archiveViews(info, navigation)

  const tabs = [
    { id: "archive:Browser", kind: "closed", title: "Reference page" },
    { id: "archive:Shell", kind: "terminal", title: "Terminal Ended" },
    { id: "archive:Extra", kind: "chat", title: "Notes", harness: "codex" },
    { id: "archive:Doc", kind: "closed", title: "Notes.md" },
    { id: "archive:Panel", kind: "closed", title: "Review" }
  ]
  assert.deepEqual(workspaces, [
    {
      archived: true,
      section: "archived",
      heading: "Archived",
      id: "workspace",
      name: "Workspace",
      project: "Project",
      handle: "workspace",
      home: main,
      tabs
    }
  ])
  assert.deepEqual(new Set(routes.keys()), new Set([route, ...tabs.map((tab) => tab.id)]))
  assert.doesNotMatch(JSON.stringify([...routes.values()]), /private|native-thread|Notes.md/)
  assert.deepEqual(navigation, before)
})

test("the first visible pane wins without a main and an empty workspace has no synthetic tab", () => {
  const { navigation } = fixture()
  delete navigation.workspaces[0].mainSessionId
  navigation.panes.push(pane("New", "new-tab", "a"))
  const [workspace] = archiveViews(info, navigation).workspaces
  assert.deepEqual(workspace.home, { id: "archive:New", kind: "empty-tab", title: "Empty Tab" })
  assert.deepEqual(workspace.tabs, [main])

  navigation.panes = []
  const { workspaces, routes } = archiveViews(info, navigation)
  assert.equal(workspaces[0].home, null)
  assert.deepEqual(workspaces[0].tabs, [])
  assert.equal(routes.size, 0)
})

test("every placeholder rechecks navigation and returns an empty page without a resource read", async () => {
  const page = fixture()
  const { navigation } = page
  navigation.panes = [
    pane("Shell", "terminal", "a"),
    pane("New", "new-tab", "b"),
    pane("Blank", "chat", "c"),
    pane("File", "file", "d", { resourceKind: "file", resourceId: "/private/file" }),
    pane("Web", "browser", "e"),
    pane("Tool", "panel", "f", { providerId: "plugin:tool" })
  ]
  const { routes } = archiveViews(info, navigation)
  for (const id of ["Shell", "New", "Blank", "File", "Web", "Tool"]) {
    const key = "archive:" + id
    const { get, reads } = reader(page)
    const reply = await readArchive(routes.get(key), info, get)
    assert.deepEqual(reply, { route: key, ok: true, lines: [] })
    assert.deepEqual(reads, ["navigation"])
  }
})

test("an unavailable main stays a placeholder and never reads another archive or a draft", async () => {
  for (const change of [
    { agentSessionId: undefined },
    { agentSessionId: "" },
    { agentSessionId: " " },
    { isArchived: false },
    { isArchived: undefined },
    { archivedAt: undefined },
    { archivedAt: createdAt },
    { createdAt: "bad" }
  ]) {
    const page = fixture()
    setSession(page, change)
    page.navigation.panes.push(pane("first", "terminal", "a"))
    const { routes, workspaces } = archiveViews(info, page.navigation)
    assert.deepEqual(workspaces[0].home, emptyChat)
    const { get, reads } = reader(page)
    const reply = await readArchive(routes.get(route), info, get)
    assert.deepEqual(reply, { route, ok: true, lines: [] })
    assert.deepEqual(reads, ["navigation"])
  }
})

test("a changed placeholder cannot open a replacement resource or gain access to history", async () => {
  const page = fixture()
  const { navigation } = page
  setSession(page, { agentSessionId: "" })
  const file = pane("Doc", "file", "b", { resourceKind: "file", resourceId: "/private/old" })
  navigation.panes.push(file)
  const { routes } = archiveViews(info, navigation)

  file.resourceId = "/private/new"
  setSession(page, { agentSessionId: "established" })
  for (const id of [route, "archive:Doc"]) {
    const { get, reads } = reader(page)
    await assert.rejects(readArchive(routes.get(id), info, get), /no longer available/)
    assert.deepEqual(reads, ["navigation"])
  }
})

test("the newest 128 archives use absolute time and break ties by workspace ID", () => {
  const { navigation } = fixture()
  const [workspace] = navigation.workspaces
  const older = { ...workspace, mainSessionId: undefined, archivedAt: createdAt }
  navigation.workspaces = Array.from({ length: 127 }, (_, i) => ({
    ...older,
    id: "old-" + String(i).padStart(3, "0")
  }))
  navigation.workspaces.push(
    workspace,
    { ...older, id: "Alpha", archivedAt: "2026-04-13T19:11:00+02:00" },
    { ...older, id: "new", archivedAt: "2026-04-13T10:12:00-07:00" }
  )
  navigation.panes.push(pane("hidden", "browser", "a", { workspaceId: "old-126" }))

  const { workspaces, routes } = archiveViews(info, navigation)
  assert.equal(workspaces.length, 128)
  assert.deepEqual(
    workspaces.slice(0, 3).map((w) => w.id),
    ["new", "Alpha", "workspace"]
  )
  assert.equal(workspaces.at(-1).id, "old-124")
  assert.deepEqual([...routes.keys()], [route])
})

test("the 64 visible tabs retain a late main without registering overflow panes", () => {
  const { navigation } = fixture()
  for (let i = 0; i < 65; i++) {
    const position = String(i).padStart(2, "0")
    navigation.panes.push(pane("tab-" + position, "browser", position))
  }
  const { workspaces, routes } = archiveViews(info, navigation)
  const [{ home, tabs }] = workspaces
  assert.deepEqual(home, main)
  assert.equal(tabs.length, 63)
  assert.equal(tabs[0].id, "archive:tab-00")
  assert.equal(tabs.at(-1).id, "archive:tab-62")
  assert.equal(routes.size, 64)
  assert.equal(routes.has("archive:tab-63"), false)
})

test("only a local machine and a full navigation snapshot can list archives", () => {
  const { navigation } = fixture()
  const empty = { workspaces: [], routes: new Map() }
  for (const change of [
    { kind: "remote" },
    { kind: undefined },
    { id: "LOCAL" },
    { machineId: "" },
    { machineId: "invalid/id" }
  ]) {
    assert.deepEqual(archiveViews({ ...info, ...change }, navigation), empty)
  }
  for (const change of [
    { deleted: [] },
    { projects: null },
    { workspaces: {} },
    { panes: undefined },
    { sessions: false },
    { eventCursor: -1 }
  ]) {
    assert.deepEqual(archiveViews(info, { ...navigation, ...change }), empty)
  }
})

test("archived workspaces require unambiguous local ownership and real, ordered timestamps", () => {
  const { navigation } = fixture()
  const [project] = navigation.projects
  const [location] = project.locations
  const [workspace] = navigation.workspaces
  const changes = [
    { projects: [project, { ...project, id: "PROJECT" }] },
    { workspaces: [workspace, { ...workspace, id: "WORKSPACE", isArchived: false }] },
    { projects: [{ ...project, isBot: true }] },
    { projects: [{ ...project, serverId: "remote" }] },
    { projects: [{ ...project, locations: [{ ...location, projectId: "unrelated" }] }] },
    { projects: [{ ...project, locations: [location, { ...location, serverId: "LOCAL" }] }] }
  ]
  for (const patch of [
    { projectId: "PROJECT" },
    { serverId: "other" },
    { isArchived: false },
    { isArchived: 1 },
    { createdAt: undefined },
    { createdAt: "bad" },
    { archivedAt: earlier },
    { archivedAt: undefined },
    { archivedAt: "2026-04-20T15:00:00" },
    { archivedAt: "2027-02-29T15:00:00Z" },
    { archivedAt: "2026-04-20T24:00:00Z" }
  ]) {
    changes.push({ workspaces: [{ ...workspace, ...patch }] })
  }
  for (const change of changes) {
    const result = archiveViews(info, { ...navigation, ...change })
    assert.deepEqual(result, { workspaces: [], routes: new Map() })
  }
})

test("ambiguous IDs and foreign assignments cannot supply a tab or route", () => {
  const { navigation } = fixture()
  const [original] = navigation.panes
  const [session] = navigation.sessions
  const [workspace] = navigation.workspaces
  const conflict = { ...original, id: "other", resourceId: sessionId.toUpperCase() }
  const changes = [
    { panes: [original, { ...original, id: "CHATPANE" }] },
    { panes: [original, { ...conflict, workspaceId: "outside" }] },
    { panes: [original, { ...conflict, paneType: "browser" }] },
    { sessions: [session, { ...session, id: sessionId.toUpperCase() }] },
    { workspaces: [workspace, { ...workspace, id: "other", mainSessionId: conflict.resourceId }] }
  ]
  for (const patch of [
    { id: "../unsafe" },
    { providerId: "unknown" },
    { resourceKind: "file" },
    { resourceId: "../unsafe" },
    { resourceId: sessionId.toUpperCase() },
    { resourceServerId: "remote" },
    { workspaceId: "other" },
    { checkoutId: "other" }
  ]) {
    changes.push({ panes: [{ ...original, ...patch }] })
  }
  for (const patch of [{ workspaceId: "other" }, { serverId: "remote" }, { projectId: "other" }])
    changes.push({ sessions: [{ ...session, ...patch }] })

  for (const change of changes) {
    const { workspaces, routes } = archiveViews(info, { ...navigation, ...change })
    const row = workspaces.find((candidate) => candidate.id === "workspace")
    assert.equal(row.home, null)
    assert.deepEqual(row.tabs, [])
    assert.equal(routes.size, 0)
  }
})

test("archive reads keep settled text and inert badges while the live guard still rejects them", async () => {
  const page = fixture()
  const { navigation, detail } = page
  const expected = archiveViews(info, navigation).routes.get(route)
  navigation.eventCursor++
  navigation.workspaces[0].name = "Renamed"
  const [prompt, answer] = detail.items
  const app = {
    viewId: "view",
    serverId: "plugin",
    serverName: "Review",
    resourceUri: "ui://private/view",
    toolName: "inspect"
  }
  const image = {
    fileId: "9abc0000-1111-4222-8333-9999abcc0000",
    name: "fern.png",
    kind: "image",
    mimeType: "image/png",
    sizeBytes: 128
  }
  detail.items = [
    { ...answer, id: messageId, text: "Ready", hasDetails: true },
    {
      ...prompt,
      messageId,
      text:
        'See <codevisor-quote role="assistant" message="' +
        messageId +
        '">Ready</codevisor-quote> now',
      attachments: [image]
    },
    { ...answer, id: "analysis", phase: "analysis" },
    { ...answer, id: "draft", isGenerating: true },
    { ...answer, id: "event", text: "<codevisor-event>hidden" },
    {
      ...answer,
      apps: [app],
      text: "Read [notes](./private.md) and [docs](https://private.invalid)",
      startedAt: createdAt,
      endedAt: later
    }
  ]
  mirrorTranscript(detail)
  const { get, reads } = reader(page)
  const reply = await readArchive(expected, info, get)

  assert.deepEqual(reads, ["navigation", sessionPath])
  assert.deepEqual(reply, {
    route,
    ok: true,
    lines: [
      { user: false, seconds: -1, text: "Ready" },
      {
        user: true,
        seconds: -1,
        text: "See “Ready” now",
        quotes: [{ start: 4, end: 15, label: "Ready" }],
        files: [{ id: "", name: "fern.png", image: false }]
      },
      {
        user: false,
        seconds: 60,
        text: "Read notes and docs",
        apps: [{ title: "Review", tool: "inspect" }]
      }
    ]
  })
  assert.throws(() => conversation(page.expected, detail), /identity changed/)
  delete detail.session.isArchived
  assert.throws(() => conversation(page.expected, detail), /identity changed/)
})

test("an archive must still describe the same local pane before requesting its chat", async () => {
  const { navigation } = fixture()
  const expected = archiveViews(info, navigation).routes.get(route)
  const changes = {
    machine: (_, server) => (server.machineId = "replacement"),
    cursor: (n) => n.eventCursor--,
    project: (n) => (n.projects[0].createdAt = earlier),
    bot: (n) => (n.projects[0].isBot = true),
    workspace: (n) => (n.workspaces[0].createdAt = earlier),
    restore: (n) => (n.workspaces[0].isArchived = false),
    rearchive: (n) => {
      n.workspaces[0].archivedAt = createdAt
      n.sessions[0].archivedAt = createdAt
    },
    pane: (n) => (n.panes[0].createdAt = earlier),
    duplicate: (n) => n.panes.push({ ...n.panes[0], id: "chatpane" }),
    moved: (n) => (n.sessions[0].workspaceId = "other"),
    session: (n) => (n.sessions[0].createdAt = earlier),
    agent: (n) => (n.sessions[0].agentSessionId = "replacement"),
    remote: (n) => (n.panes[0].resourceServerId = "remote")
  }
  for (const [reason, change] of Object.entries(changes)) {
    const page = fixture()
    const server = { ...info }
    change(page.navigation, server)
    const { get, reads } = reader(page)
    await assert.rejects(readArchive(expected, server, get), /no longer available/, reason)
    assert.deepEqual(reads, ["navigation"], reason)
  }
})

test("detail must match the verified archived session and every item must belong to it", async () => {
  const page = fixture()
  const expected = archiveViews(info, page.navigation).routes.get(route)
  for (const change of [
    { id: sessionId.toUpperCase() },
    { serverId: "other" },
    { workspaceId: "other" },
    { projectId: "other" },
    { createdAt: earlier },
    { agentSessionId: "other" },
    { agentSessionId: undefined },
    { harnessId: "other" },
    { harnessAccountId: "other" },
    { archivedAt: createdAt },
    { archivedAt: undefined },
    { isArchived: false },
    { isArchived: undefined }
  ]) {
    const source = fixture()
    Object.assign(source.detail.session, change)
    const { get, reads } = reader(source)
    await assert.rejects(readArchive(expected, info, get), /identity changed/)
    assert.deepEqual(reads, ["navigation", sessionPath])
  }
  page.detail.items[0].sessionId = "other"
  const { get } = reader(page)
  await assert.rejects(readArchive(expected, info, get), /identity changed/)
})

test("archived long answers remain inert and require the same archive on completion", async () => {
  const page = fixture()
  const item = page.detail.items.at(-1)
  const text = "A".repeat(24000) + " [Final note](notes.md)"
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: text.length * 2,
    revision: 1,
    generation: 0
  }
  Object.assign(item, {
    text: text.slice(0, 24000),
    id: messageId,
    role: "assistant",
    phase: "final",
    textRevision: 1,
    textGeneration: 0,
    messageId: "imported-text",
    textResource: { itemId: messageId, entryKey: "imported-text", fields: [field] }
  })
  mirrorTranscript(page.detail)
  const expected = archiveViews(info, page.navigation).routes.get(route)
  const { get } = reader(page)
  const path =
    sessionPath + "/transcript/" + messageId + "/body?key=imported-text&field=text&position="
  let changed = false
  async function read(source) {
    if (!source.startsWith(path)) return get(source)
    const position = Number(source.slice(path.length))
    const chunk = {
      position,
      text: text.slice(position * 8192, (position + 1) * 8192),
      encoding: "text",
      revision: 0
    }
    if ((position + 1) * 8192 < text.length) chunk.nextPosition = position + 1
    else if (changed) page.navigation.sessions[0].isArchived = false
    return chunk
  }
  const { lines } = await readArchive(expected, info, read)
  assert.equal(lines.at(-1).text, "A".repeat(24000) + " Final note")
  assert.equal(lines.at(-1).message, undefined)
  assert.equal(lines.at(-1).detail, undefined)
  changed = true
  await assert.rejects(readArchive(expected, info, read), /no longer available/)
})
