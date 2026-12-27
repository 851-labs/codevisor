import assert from "node:assert/strict"
import { test } from "node:test"

import { projectBots, verifyBot } from "./bot-roster.mjs"
import { chat } from "./delivery-fixture.mjs"
import { projectNavigation } from "./workspaces.mjs"

const info = { kind: "local", id: "local", machineId: "mac", version: "dev" }
const projectCreated = "2026-10-01T00:00:00.000Z"
const workspaceCreated = "2026-10-01T00:00:01.000Z"
const sessionCreated = "2026-10-01T00:00:02.000Z"
const botCreated = "2026-10-01T00:00:03.000Z"
const later = "2026-10-03T00:00:00.000Z"
const botLabel = { id: "atlas", name: "Atlas", symbol: "wand.and.stars" }
const atlas = { ...botLabel, harness: "codex" }

test("listBots and navigation yield only display fields and a separate immutable route", () => {
  const data = listing(home())
  const [bot] = data.bots
  bot.name = " Atlas\n"
  bot.about = "Private bot instructions"
  bot.configSelections = { model: "private-model" }
  const [session] = data.navigation.sessions
  session.configSelections = bot.configSelections
  session.agentSessionId = "private-thread"
  session.harnessAccountId = "private-account"
  session.latestBotMessage = { text: "  Deployed\n\t the   fix ", attachmentNames: ["log.txt"] }
  session.unreadCount = 2
  const before = structuredClone(data)

  const { rows, routes } = projectList(data)

  assert.deepEqual(rows, [{ ...atlas, preview: "Deployed the fix", unread: true }])
  assert.deepEqual([...routes.keys()], ["atlas"])
  const route = routes.get("atlas")
  assert.deepEqual(route, {
    id: "atlas",
    server: "local",
    machine: "mac",
    project: "project-atlas",
    workspace: "workspace-atlas",
    session: "session-atlas",
    botCreated,
    projectCreated,
    workspaceCreated,
    sessionCreated,
    state: "active",
    archivedAt: ""
  })
  assert.ok(Object.isFrozen(route))
  assert.deepEqual(data, before)
})

test("Code, helpers and neighboring chats cannot supply another bot's preview or status", () => {
  const first = home()
  const second = home("scout")
  const busy = {
    sidebarState: "inProgress",
    unreadCount: 1,
    latestBotMessage: { text: "Private reply", attachmentNames: [] }
  }
  Object.assign(second.session, busy, { latestBotMessage: { text: "Scout replied" } })
  const { navigation: code } = chat()
  Object.assign(code.sessions[0], busy)
  const data = listing(first, second)
  const { navigation } = data
  for (const key of ["projects", "workspaces", "sessions", "panes", "checkouts"])
    navigation[key].push(...code[key])
  navigation.sessions.unshift(
    { ...first.session, ...busy, id: "side" },
    {
      ...busy,
      id: "helper",
      serverId: "local",
      projectId: "project",
      createdByAgentId: first.session.id
    }
  )
  navigation.sessions.reverse()

  const { rows, routes } = projectList(data)
  assert.deepEqual(rows, [
    atlas,
    { ...atlas, id: "scout", preview: "Scout replied", status: "working", unread: true }
  ])
  assert.deepEqual([...routes.keys()], ["atlas", "scout"])
  assert.deepEqual([...projectNavigation(info, navigation).routes.keys()], [code.sessions[0].id])
})

test("only the local installation and a full roster can supply routes", () => {
  const { navigation, bots } = listing(home())
  for (const change of [
    { kind: "remote" },
    { kind: undefined },
    { id: "LOCAL" },
    { id: "mac" },
    { machineId: "" },
    { machineId: "bad/id" }
  ]) {
    assertEmpty(projectBots({ ...info, ...change }, navigation, bots))
  }
  assertEmpty(projectBots(info, navigation, { bots }))
  assertEmpty(projectBots(info, { ...navigation, deleted: [] }, bots))
  for (const key of ["projects", "workspaces", "sessions", "panes"])
    assertEmpty(projectBots(info, { ...navigation, [key]: null }, bots))
})

test("every home link is exact, local, live and backed by its own creation identity", () => {
  const cases = {
    bot: [
      { id: "bad/id" },
      { name: "\n" },
      { serverId: "mac" },
      { projectId: "PROJECT-ATLAS" },
      { workspaceId: "WORKSPACE-ATLAS" },
      { sessionId: "SESSION-ATLAS" },
      { isArchived: "false" },
      { archivedAt: later }
    ],
    project: [{ isBot: false }, { isBot: undefined }, { isScratch: true }, { locations: [] }],
    workspace: [
      { serverId: "remote" },
      { projectId: "project" },
      { mainSessionId: undefined },
      { mainSessionId: "SESSION-ATLAS" },
      { isArchived: true },
      { archivedAt: later }
    ],
    session: [
      { serverId: undefined },
      { serverId: "LOCAL" },
      { projectId: "project" },
      { workspaceId: undefined },
      { workspaceId: "WORKSPACE-ATLAS" },
      { isArchived: true },
      { archivedAt: later }
    ]
  }
  for (const [key, changes] of Object.entries(cases)) {
    for (const createdAt of [undefined, " ", 1, {}]) changes.push({ createdAt })
    for (const change of changes) {
      const item = home()
      Object.assign(item[key], change)
      assertEmpty(projectList(listing(item)), key + " " + Object.keys(change))
    }
  }
})

test("a case alias or competing claim invalidates only the affected home", () => {
  for (const field of ["id", "projectId", "workspaceId", "sessionId"]) {
    const data = listing(home(), home("scout"))
    const other = home("shadow").bot
    other[field] = data.bots[0][field].toUpperCase()
    other.serverId = "remote"
    data.bots.push(other)
    assert.deepEqual([...projectList(data).routes.keys()], ["scout"], field)
  }

  for (const [table, field] of [
    ["projects", "id"],
    ["sessions", "id"],
    ["workspaces", "id"],
    ["workspaces", "mainSessionId"]
  ]) {
    const data = listing(home())
    const rows = data.navigation[table]
    const alias = rows[0][field].toUpperCase()
    rows.push({ id: "other", [field]: alias, projectId: "code", serverId: "remote" })
    assertEmpty(projectList(data), table + " " + field)
  }
})

test("the local project location must be exact and unique when locations are supplied", () => {
  const item = home()
  const [local] = item.project.locations
  const remote = { ...local, id: "other", serverId: "remote" }
  item.project.locations = [remote, local]
  assert.deepEqual(projectList(listing(item)).rows, [atlas])
  for (const locations of [
    [remote],
    [{ ...local, projectId: "project" }],
    [local, { ...remote, serverId: "LOCAL" }]
  ]) {
    item.project.locations = locations
    assertEmpty(projectList(listing(item)))
  }
})

test("a closed home stays available but a conflicting chat pane never becomes a fallback", () => {
  const data = listing(home())
  const { navigation } = data
  const [pane] = navigation.panes
  navigation.panes = []
  assert.deepEqual(projectList(data).rows, [atlas])

  for (const panes of [
    [{ ...pane, workspaceId: "other" }],
    [{ ...pane, resourceServerId: "remote" }],
    [{ ...pane, providerId: "other" }],
    [{ ...pane, resourceId: "SESSION-ATLAS" }],
    [pane, { ...pane, id: "other" }],
    [pane, { ...pane, id: pane.id.toUpperCase(), resourceId: "other" }]
  ]) {
    navigation.panes = panes
    assertEmpty(projectList(data))
  }
})

test("unread errors outrank requests and work, independently of unread counts", () => {
  const working = { sidebarState: "inProgress" }
  const waiting = { ...working, actionRequired: true }
  const malformed = { actionRequired: "true", hasUnreadError: 1, unreadCount: "1" }
  for (const [state, indicators] of [
    [
      { ...waiting, hasUnreadError: true },
      { status: "failed", unread: true }
    ],
    [waiting, { status: "waiting" }],
    [{ ...working, pendingPlanApproval: true }, { status: "waiting" }],
    [{ ...working, lastTurnFailure: "error" }, { status: "working" }],
    [{ sidebarState: "unread", unreadCount: 1 }, { unread: true }],
    [{ sidebarState: "errored", lastTurnFailure: "error" }, {}],
    [{ sidebarState: "waitingForUser", ...malformed }, {}]
  ]) {
    const item = home()
    Object.assign(item.session, state)
    assert.deepEqual(projectList(listing(item)).rows, [{ ...atlas, ...indicators }])
  }
})

test("previews are bounded and use only message text or its first attachment name", () => {
  const item = home()
  item.bot.symbolName = "not.a.bot.icon"
  const plain = { ...atlas, symbol: "sparkles" }
  for (const [message, expected] of [
    [{ text: " \n", attachmentNames: ["log.txt", "b.png"] }, { preview: "Attachment: log.txt" }],
    [{ text: "x".repeat(280) }, { preview: "x".repeat(256) }],
    [{ text: "x\u0000y\t z" }, { preview: "x y z" }],
    [{ text: "Run 9abc0000-1111-4222-8333-9999abcc0000" }, { preview: "Run …" }],
    [{ text: "Another chat", sessionId: "code" }, {}],
    [{ text: "Read " + item.bot.rootPath }, {}],
    [{ text: "access_token=private" }, {}],
    [{ text: "Authorization: Bearer private" }, {}],
    [{ text: '<codevisor-quote message="private">secret</codevisor-quote>' }, {}],
    [{ text: "", attachmentNames: ["/private/log.txt"] }, {}],
    [{ text: { raw: "not for display" } }, {}],
    [undefined, {}]
  ]) {
    item.session.latestBotMessage = message
    assert.deepEqual(projectList(listing(item)).rows, [{ ...plain, ...expected }])
  }
})

test("verification ignores presentation changes but catches each replaced record", () => {
  const item = home()
  const data = listing(item)
  const expected = projectList(data).routes.get("atlas")
  item.bot.name = "Renamed"
  item.bot.updatedAt = later
  item.workspace.sidebarPosition = "4000000000008"
  item.session.latestBotMessage = { text: "Done", attachmentNames: [] }
  const refreshed = projectList(data)
  verifyBot(expected, refreshed.routes.get("atlas"))
  assert.deepEqual(refreshed.rows, [{ ...atlas, name: "Renamed", preview: "Done" }])

  for (const key of ["bot", "project", "workspace", "session"]) {
    const replacement = home()
    replacement[key].createdAt = later
    const fresh = projectList(listing(replacement)).routes.get("atlas")
    assert.throws(() => verifyBot(expected, fresh), /no longer available/, key)
  }
  for (const key of ["id", "machine", "server", "project", "workspace", "session"]) {
    const changed = { ...expected, [key]: "other" }
    assert.throws(() => verifyBot(expected, changed), /no longer available/, key)
  }
  assert.throws(() => verifyBot(expected, undefined), /no longer available/)
  assert.throws(() => verifyBot({}, {}), /no longer available/)
})

test("archive, restoration and re-archiving invalidate previously verified routes", () => {
  const item = home()
  const data = listing(item)
  const active = projectList(data).routes.get("atlas")
  item.bot.isArchived = true
  const archived = projectList(data).routes.get("atlas")
  assert.equal(archived.state, "archived")
  assert.throws(() => verifyBot(active, archived), /no longer available/)
  assert.throws(() => verifyBot(archived, active), /no longer available/)

  item.bot.archivedAt = "2026-10-02T00:00:00Z"
  const dated = projectList(data).routes.get("atlas")
  item.bot.archivedAt = later
  const fresh = projectList(data).routes.get("atlas")
  assert.throws(() => verifyBot(dated, fresh), /no longer available/)
})

test("bots use home positions with a creation-time fallback and bot ID tie-break", () => {
  const older = home("older", "0000000000000")
  const newer = home("newer")
  delete newer.workspace.sidebarPosition
  newer.workspace.createdAt = later
  older.bot.updatedAt = later
  const data = listing(
    older,
    home("z", "4000000000008"),
    home("a", "4000000000008"),
    newer,
    home("first", "2000000000008")
  )
  assert.deepEqual(
    projectList(data).rows.map((row) => row.id),
    ["first", "a", "z", "newer", "older"]
  )
})

test("ungrouped bots precede bot sections and archives follow newest first", () => {
  const old = home("old", "1000000000008")
  const recent = home("recent")
  Object.assign(old.bot, { isArchived: true, archivedAt: "2026-10-03T01:00:00+02:00" })
  Object.assign(recent.bot, { isArchived: true, archivedAt: later })
  const data = listing(old, home("z"), home("a"), home("solo"), recent, home("x"))
  const sections = {
    namespace: "bot-sections",
    entries: [
      entry("section:later", { name: "Later", position: "8000000000008" }),
      entry("section:work", { name: " Work ", position: "4000000000008" }, 2),
      entry("section:work", { name: "Stale", position: "1000000000008" }),
      entry("member:x", { section: "later" }),
      entry("member:A", { section: "WORK" }),
      entry("member:z", { section: "work" }),
      entry("member:old", { section: "work" }),
      entry("member:solo", { section: "work" }),
      { ...entry("member:solo", null, 2), deleted: true },
      entry("member:workspace-solo", { section: "work" })
    ]
  }
  const archive = { section: "archived", archived: true }
  assert.deepEqual(projectList(data, sections).rows, [
    { ...atlas, id: "solo" },
    { ...atlas, id: "a", section: "section:work", heading: "Work" },
    { ...atlas, id: "z", section: "section:work" },
    { ...atlas, id: "x", section: "section:later", heading: "Later" },
    { ...botLabel, id: "recent", ...archive, heading: "Archived" },
    { ...botLabel, id: "old", ...archive }
  ])
  const code = projectList(data, { ...sections, namespace: "workspace-sections" })
  assert.deepEqual(code.rows[0], { ...atlas, id: "a" })
})

test("the same 128 routes survive section-free verification after global duplicate checks", () => {
  const homes = Array.from({ length: 130 }, (_, i) => home(numberedBot(i)))
  const data = listing(...homes.toReversed())
  data.bots.push({ ...home("shadow").bot, serverId: "remote", id: "B000" })
  const grouped = projectList(data, {
    namespace: "bot-sections",
    entries: [
      entry("section:work", { name: "Work", position: "4000000000008" }),
      entry("member:b001", { section: "work" })
    ]
  })

  const expected = Array.from({ length: 128 }, (_, i) => numberedBot(i + 1))
  assert.deepEqual(
    grouped.rows.map((row) => row.id),
    [...expected.slice(1), "b001"]
  )
  assert.deepEqual(
    [...grouped.routes.keys()].toSorted((a, b) => a.localeCompare(b)),
    expected
  )
  const fresh = projectList(data)
  for (const key of expected) verifyBot(grouped.routes.get(key), fresh.routes.get(key))
})

function entry(key, value, wallMs = 1) {
  return { key, value, timestamp: { wallMs, counter: 0, deviceId: "device" } }
}

function home(id = "atlas", sidebarPosition = "8000000000008") {
  const projectId = "project-" + id
  const workspaceId = "workspace-" + id
  const sessionId = "session-" + id
  const rootPath = "/private/bots/" + id
  const serverId = "local"
  const location = {
    id: "location-" + id,
    serverId,
    projectId,
    folderPath: rootPath,
    createdAt: projectCreated
  }
  const project = {
    id: projectId,
    isBot: true,
    name: "Private project",
    origin: "codevisor",
    locations: [location],
    createdAt: projectCreated
  }
  const workspace = {
    id: workspaceId,
    serverId,
    projectId,
    mainSessionId: sessionId,
    name: "Private workspace",
    handle: "private-" + id,
    hasCustomName: false,
    rootDirectory: rootPath,
    sidebarPosition,
    isArchived: false,
    createdAt: workspaceCreated
  }
  const session = {
    id: sessionId,
    serverId,
    projectId,
    workspaceId,
    harnessId: "codex",
    title: "Private title",
    origin: "codevisor",
    cwd: rootPath,
    createdAt: sessionCreated
  }
  const pane = {
    id: sessionId,
    workspaceId,
    providerId: "codevisor",
    paneType: "chat",
    title: "Private title",
    revision: 1,
    resourceKind: "session",
    resourceId: sessionId,
    createdAt: sessionCreated
  }
  const bot = {
    id,
    serverId,
    projectId,
    workspaceId,
    sessionId,
    name: "Atlas",
    symbolName: "wand.and.stars",
    mascot: { color: "blue", hat: "cap", eyewear: "none" },
    harnessId: "codex",
    rootPath,
    projects: [
      { projectId: "project", folderName: "repo", path: rootPath + "/repo", branch: "work" }
    ],
    isArchived: false,
    createdAt: botCreated
  }
  return { project, workspace, session, pane, bot }
}

function listing(...homes) {
  return {
    bots: homes.map((item) => item.bot),
    navigation: {
      eventCursor: 12,
      projects: homes.map((item) => item.project),
      workspaces: homes.map((item) => item.workspace),
      sessions: homes.map((item) => item.session),
      panes: homes.map((item) => item.pane),
      checkouts: []
    }
  }
}

function numberedBot(index) {
  return "b" + String(index).padStart(3, "0")
}

function projectList({ navigation, bots }, sections) {
  return projectBots(info, navigation, bots, sections)
}

function assertEmpty(result, reason) {
  assert.deepEqual(result, { rows: [], routes: new Map() }, reason)
}
