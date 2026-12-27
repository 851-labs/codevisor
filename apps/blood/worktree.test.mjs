import assert from "node:assert/strict"
import { test } from "node:test"

import { acceptsBoot } from "./records.mjs"
import { hasSandboxChoices, projectCatalog, projectNavigation } from "./worktree.mjs"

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
        category: "model",
        options: [
          { name: "Live", value: "m" },
          { name: "Other", value: "m" }
        ]
      },
      {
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
