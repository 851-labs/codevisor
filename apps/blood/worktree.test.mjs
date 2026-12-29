import assert from "node:assert/strict"
import { test } from "node:test"

import { mirrorTranscript, createdAt, sessionId } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { acceptsBoot } from "./records.mjs"
import { hasSandboxChoices, projectCatalog, projectNavigation, worktree } from "./worktree.mjs"

test("a turn ending between navigation and detail needs another refresh", async (t) => {
  const { root, pages, detail } = await localServer(t)
  const navigation = pages.get("/v1/navigation")
  Object.assign(navigation.sessions[0], { sidebarState: "inProgress", workingStartedAt: createdAt })
  const client = await worktree(root, { live: true })
  t.after(() => client.close())

  const completed = await client.open(sessionId)
  assert.equal(completed.lines.at(-1).text, detail.items.at(-1).text)
  assert.equal(completed.ticket, undefined)
  assert.equal(completed.following, true)

  navigation.sessions[0] = structuredClone(detail.session)
  navigation.eventCursor++
  const refreshed = await client.open(sessionId)
  assert.ok(refreshed.ticket)
  assert.equal(refreshed.following, false)
})

test("one worktree machine needs a verified alternative for a run location label", () => {
  const entry = { id: "example", provider: "org.example", name: "Example" }
  assert.equal(hasSandboxChoices({ profiles: [entry] }), true)
  for (const profiles of [
    undefined,
    [],
    [null],
    [entry, { ...entry, id: "EXAMPLE" }],
    [{ ...entry, provider: "." }],
    [{ ...entry, name: " " }]
  ])
    assert.equal(hasSandboxChoices({ profiles }), false)
})

const boot = { bootId: "boot", pid: 7, port: 3333 }
const health = { ok: true, database: "ready", processId: 7, bootId: "boot", version: "dev" }
const info = { kind: "local", id: "server", machineId: "mac", name: "This Mac", version: "dev" }

test("only the worktree's ready local process can supply the sidebar", () => {
  assert.equal(acceptsBoot(boot, health, info), true)
  for (const patch of [
    { processId: 8 },
    { bootId: "next" },
    { database: "migrating" },
    { serviceManaged: true },
    { ok: false }
  ])
    assert.equal(acceptsBoot(boot, { ...health, ...patch }, info), false)
  for (const patch of [{ version: "older" }, { kind: "remote" }, { machineId: "" }])
    assert.equal(acceptsBoot(boot, health, { ...info, ...patch }), false)
})

test("navigation includes only active, unambiguous local workspaces", () => {
  const project = { name: "Source", id: "p" }
  const workspace = { serverId: "server", name: "QA", projectId: "p", isArchived: false, id: "w" }
  const nav = {
    projects: [project, { ...project, id: "bot", isBot: true }],
    workspaces: [
      workspace,
      { ...workspace, id: "other", serverId: "remote" },
      { ...workspace, id: "past", isArchived: true },
      { ...workspace, id: "home", projectId: "bot" },
      { ...workspace, id: "duplicate" },
      { ...workspace, id: "DUPLICATE" }
    ]
  }
  const result = projectNavigation(info, nav)
  assert.deepEqual(result.projects, [project])
  assert.deepEqual(result.workspaces, [
    { id: "w", name: "QA", project: "Source", handle: "", tabs: [], home: null }
  ])
})

test("the picker accepts only available models and never loads account data", () => {
  const row = {
    harness: { id: "one", name: "Harness", readiness: { state: "ready" } },
    configOptions: [
      {
        id: "model",
        category: "model",
        currentValue: "hidden",
        options: [
          { name: "Live", value: "m" },
          { name: "Other", value: "hidden", blocked: true }
        ]
      },
      {
        id: "reasoning",
        category: "thought_level",
        options: [{ name: "High", value: "high" }],
        currentValue: "high"
      }
    ],
    accounts: [{ id: "irrelevant" }]
  }
  const missing = {
    ...row,
    harness: { ...row.harness, id: "two", readiness: { state: "missing" } }
  }
  assert.deepEqual(projectCatalog({ harnesses: [row, missing] }), [
    {
      id: "one",
      name: "Harness",
      models: [{ id: "m", name: "Live" }],
      efforts: [{ id: "high", name: "High" }],
      effort: "high"
    }
  ])
})

test("workspace routes require the local chat, project and pane together", () => {
  const w = {
    id: "w",
    serverId: "server",
    projectId: "p",
    createdAt: "start",
    isArchived: false,
    mainSessionId: "main"
  }
  const s = {
    id: "main",
    serverId: "server",
    projectId: "p",
    workspaceId: "w",
    createdAt: "created",
    title: "One"
  }
  const p = {
    id: "chat",
    providerId: "codevisor",
    resourceKind: "session",
    paneType: "chat",
    resourceId: "main",
    workspaceId: "w"
  }
  const nav = {
    projects: [{ id: "p", name: "Project" }],
    workspaces: [w],
    sessions: [s],
    panes: [p]
  }
  const result = projectNavigation(info, {
    ...nav,
    panes: [{ ...p, id: "sidechat", resourceId: "side" }, p],
    sessions: [s, { ...s, id: "side" }]
  })
  assert.deepEqual(
    [result.workspaces[0].home.id, ...result.workspaces[0].tabs.map((c) => c.id)],
    ["main", "side"]
  )
  assert.equal(result.routes.get("main").pane, "chat")
  for (const patch of [
    { sessions: [s, { ...s, id: "MAIN" }] },
    { sessions: [{ ...s, isArchived: true }] },
    { sessions: [{ ...s, projectId: "other" }] },
    { sessions: [{ ...s, workspaceId: "other" }] },
    { sessions: [{ ...s, serverId: "other" }] },
    { panes: [{ ...p, resourceServerId: "other" }] },
    { panes: [{ ...p, resourceKind: "file" }] },
    { panes: [{ ...p, workspaceId: "other" }] },
    { workspaces: [{ ...w, isArchived: true }] }
  ])
    assert.equal(projectNavigation(info, { ...nav, ...patch }).routes.size, 0)
})

test("an explicitly final answer grows only on the live reader and settles on the same row", async (t) => {
  const { root, detail, prompts } = await localServer(t)
  const id = "1a53c958-5294-4bd1-a112-7854b6929154"
  const tail = detail.items.at(-1)
  Object.assign(tail, { id, isGenerating: true, text: "One" })
  mirrorTranscript(detail)
  const live = await worktree(root, { live: true })
  t.after(() => live.close())
  const reader = await worktree(root)
  t.after(() => reader.close())

  assert.equal((await reader.open(sessionId)).lines.length, 1)
  const first = await live.open(sessionId)
  assert.deepEqual(first.lines.at(-1), {
    user: false,
    seconds: -1,
    text: "One",
    message: id,
    streaming: true
  })
  assert.equal(first.following, true)
  assert.equal(first.ticket, undefined)

  detail.eventCursor++
  tail.text = "One more"
  mirrorTranscript(detail)
  const next = await live.open(sessionId)
  assert.ok(next.cursor > first.cursor)
  assert.equal(next.lines.length, first.lines.length)
  assert.equal(next.lines.at(-1).message, id)
  assert.equal(next.lines.at(-1).text, tail.text)
  detail.eventCursor++
  tail.isGenerating = false
  mirrorTranscript(detail)
  const done = await live.open(sessionId)
  assert.equal(done.lines.length, first.lines.length)
  assert.equal(done.lines.at(-1).message, id)
  assert.equal(done.lines.at(-1).streaming, undefined)
  assert.deepEqual((await reader.open(sessionId)).lines, done.lines)
  assert.equal(prompts.length, 0)
})

test("a delayed snapshot never republishes older generated text, even after settlement", async (t) => {
  const { root, detail } = await localServer(t)
  const tail = detail.items.at(-1)
  Object.assign(tail, { id: "8574282b-d536-4836-8f64-68dbac6082d2", text: "Completed." })
  mirrorTranscript(detail)
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  const done = await client.open(sessionId)
  assert.equal(done.lines.at(-1).text, "Completed.")
  detail.eventCursor--
  tail.text = "Old draft"
  tail.isGenerating = true
  mirrorTranscript(detail)
  const old = await client.open(sessionId)
  assert.equal(old.lines.length, 1)
  assert.equal(old.following, true)
  assert.equal(old.ticket, undefined)
  delete detail.eventCursor
  const invalid = await client.open(sessionId)
  assert.equal(invalid.lines.length, 1)
})
