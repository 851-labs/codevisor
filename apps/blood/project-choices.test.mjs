import assert from "node:assert/strict"
import { test } from "node:test"

import { localProjects } from "./project-choices.mjs"

const info = { kind: "local", id: "server", machineId: "mac" }
const repoKey = "git.example/team/site"

function date(day) {
  return "2026-01-" + String(day).padStart(2, "0") + "T12:00:00.000Z"
}

function project(id, day, fields = {}, location = {}) {
  const createdAt = date(day)
  const folder = {
    id: "place-" + id,
    projectId: id,
    serverId: info.id,
    folderPath: "/private/" + id,
    createdAt,
    ...location
  }
  return { id, name: id, origin: "codevisor", createdAt, locations: [folder], ...fields }
}

function workspace(id, projectId, day, fields = {}) {
  return { id, projectId, serverId: info.id, createdAt: date(day), isArchived: false, ...fields }
}

test("ten projects yield eight choices with the oldest checkout at the group's recent rank", () => {
  const primary = project(
    "base",
    1,
    {
      name: "  Main\nApp  ",
      repoKey,
      repoUrl: "https://git.example/team/site.git",
      worktreeBase: { remote: "private", branch: "internal" },
      defaultRunLocation: "newWorktree"
    },
    { isGitRepository: true }
  )
  const navigation = {
    projects: [
      project("docs", 8),
      project("tools", 2),
      project("first", 5, { name: "Notes" }),
      project("other", 6, { repoKey }),
      project("demo", 7),
      primary,
      project("second", 4, { name: "Notes" }),
      project("pages", 9),
      project("mirror", 10, { repoKey }),
      project("app", 3)
    ],
    workspaces: [
      workspace("past", "mirror", 20, { isArchived: true, archivedAt: date(22) }),
      workspace("earlier", "mirror", 11),
      workspace("active", "tools", 19, { updatedAt: date(26) }),
      workspace("tie", "docs", 20),
      workspace("another", "other", 18),
      workspace("original", "base", 16),
      workspace("foreign", "first", 30, { serverId: "remote" }),
      workspace("least", "app", 14)
    ],
    sessions: [{ id: "chat", projectId: "demo", serverId: info.id, updatedAt: date(31) }],
    checkouts: [
      { id: "checkout", projectId: "base", path: "/private/base", serverId: info.id },
      { id: "unrelated", projectId: "base", path: "/private/elsewhere", serverId: info.id }
    ]
  }
  const before = structuredClone(navigation)

  assert.deepEqual(localProjects(info, navigation), [
    { id: "base", name: "Main App", git: true, locations: 3, worktree: true },
    { id: "docs", name: "docs", git: false, locations: 1, worktree: false },
    { id: "tools", name: "tools", git: false, locations: 1, worktree: false },
    { id: "app", name: "app", git: false, locations: 1, worktree: false },
    { id: "pages", name: "pages", git: false, locations: 1, worktree: false },
    { id: "demo", name: "demo", git: false, locations: 1, worktree: false },
    { id: "first", name: "Notes", git: false, locations: 1, worktree: false },
    { id: "second", name: "Notes", git: false, locations: 1, worktree: false }
  ])
  assert.deepEqual(navigation, before)
})

test("creation ties use UUID order and keep the selected ID's exact spelling", () => {
  const first = "aAaA2222-1111-4222-8111-111111111111"
  const second = "BBBB1111-1111-4222-8111-111111111111"
  const projects = [
    project(second, 1, { repoKey, name: "Copy" }),
    project(first, 1, { repoKey, name: "Primary", createdAt: "2026-01-01T13:00:00+01:00" })
  ]
  assert.deepEqual(localProjects(info, { projects }), [
    { id: first, name: "Primary", git: false, locations: 2, worktree: false }
  ])
})

test("only identical full repository keys link checkouts with the same display name", () => {
  const prefix = "git.example/" + "team/".repeat(52)
  const folder = { name: "Site", repoUrl: "file:///private/source" }
  const projects = [
    project("one", 1, { name: "Site", repoKey: prefix + "one" }),
    project("two", 2, { name: "Site", repoKey: prefix + "two" }),
    project("three", 3, folder),
    project("four", 4, { ...folder, repoKey: null })
  ]
  const rows = localProjects(info, { projects })
  assert.deepEqual(
    rows.map((row) => row.id),
    ["four", "three", "two", "one"]
  )
})

test("only unambiguous local workspace creation dates affect the stable order", () => {
  const projects = [project("z", 3), project("a", 3), project("older", 1)]
  const workspaces = [
    workspace("real", "older", 5),
    workspace("dup", "a", 8),
    workspace("DUP", "z", 7),
    workspace("bad/id", "a", 9),
    workspace("case", "A", 12),
    workspace("wrong", "a", 8, { serverId: "SERVER" }),
    workspace("invalid", "a", 7, { createdAt: "2026-02-30T00:00:00Z" })
  ]
  const rows = localProjects(info, { projects, workspaces })
  assert.deepEqual(
    rows.map((row) => row.id),
    ["older", "z", "a"]
  )
})

test("imported projects need a unique local session on the exact project", () => {
  const imported = { origin: "imported" }
  const projects = [
    project("local", 1, imported),
    project("inactive", 2, imported),
    project("foreign", 3, imported),
    project("ambiguous", 4, imported),
    project("native", 5),
    project("wrong", 6, imported),
    project("history", 7, imported)
  ]
  const sessions = [
    { id: "one", projectId: "local", serverId: info.id, origin: "imported" },
    { id: "two", projectId: "foreign", serverId: "remote" },
    { id: "dup", projectId: "ambiguous", serverId: info.id },
    { id: "DUP", projectId: "native", serverId: info.id },
    { id: "bad/id", projectId: "inactive", serverId: info.id },
    { id: "case", projectId: "WRONG", serverId: info.id },
    { id: "past", projectId: "history", serverId: info.id, isArchived: true, archivedAt: date(9) }
  ]
  const workspaces = [workspace("workspace", "inactive", 7)]
  const rows = localProjects(info, { projects, sessions, workspaces })
  assert.deepEqual(
    rows.map((row) => row.id),
    ["history", "native", "local"]
  )
})

test("foreign, hidden and unregistered checkouts cannot name, rank or enlarge a group", () => {
  const projects = [
    project("eligible", 5, { repoKey }),
    project("other", 6),
    project("remote", 1, { repoKey, serverId: "remote" }),
    project("away", 1, { repoKey }, { serverId: "remote" }),
    project("scratch", 1, { repoKey, isScratch: true }),
    project("bot", 1, { repoKey, isBot: true }),
    project("pending", 1, { repoKey, isCloning: true }),
    project("inactive", 1, { repoKey, origin: "imported" }),
    project("missing", 1, { repoKey, locations: [] })
  ]
  const workspaces = [workspace("recent", "remote", 20)]
  assert.deepEqual(localProjects(info, { projects, workspaces }), [
    { id: "other", name: "other", git: false, locations: 1, worktree: false },
    { id: "eligible", name: "eligible", git: false, locations: 1, worktree: false }
  ])
})

test("an unknown machine or incomplete listing cannot supply projects", () => {
  const navigation = { projects: [project("site", 1)] }
  for (const machine of [
    null,
    { ...info, kind: "remote" },
    { ...info, machineId: "" },
    { ...info, id: "bad/id" }
  ]) {
    assert.deepEqual(localProjects(machine, navigation), [])
  }
  for (const patch of [
    { projects: null },
    { workspaces: {} },
    { sessions: null },
    { checkouts: "missing" },
    { deleted: [] }
  ]) {
    assert.deepEqual(localProjects(info, { ...navigation, ...patch }), [])
  }
})

test("invalid IDs, unsafe labels and malformed keys never identify a destination", () => {
  const site = project("site", 1)
  const patches = [
    { id: "../site" },
    { id: 1 },
    { id: "a".repeat(129) },
    { origin: "unknown" },
    { isArchived: true },
    { disabled: true },
    { createdAt: "not-a-date" },
    { name: " \n " },
    { name: "/private/site" },
    { name: "api_key=private" },
    { name: "copy 08d35643-ef95-4e93-8ea6-ebcadcc00711" },
    { repoKey: [repoKey] },
    { repoKey: {} },
    { repoKey: "" },
    { repoKey: " " + repoKey },
    { repoKey: "git.example/team\nsite" },
    { repoKey: "https://git.example/team/site" },
    { repoKey: "git.example/../site" }
  ]
  for (const patch of patches) {
    const row = { ...site, ...patch }
    const location = { ...site.locations[0], projectId: row.id }
    const projects = [{ ...row, locations: [location] }, project("valid", 2, { repoKey })]
    assert.deepEqual(localProjects(info, { projects }), [
      { id: "valid", name: "valid", git: false, locations: 1, worktree: false }
    ])
  }
})

test("a local registration must be current, unique and owned by this project", () => {
  const site = project("site", 1)
  const [folder] = site.locations
  for (const locations of [
    null,
    [null],
    [{ ...folder, id: "invalid/location" }],
    [{ ...folder, projectId: "SITE" }],
    [{ ...folder, serverId: "SERVER" }],
    [{ ...folder, folderPath: "/private/../site" }],
    [{ ...folder, folderPath: "site" }],
    [{ ...folder, createdAt: "bad" }],
    [{ ...folder, retiredAt: date(3) }],
    [{ ...folder, enabled: false }],
    [folder, { ...folder, id: "second", serverId: "SERVER", folderPath: "/private/copy" }]
  ]) {
    assert.deepEqual(localProjects(info, { projects: [{ ...site, locations }] }), [])
  }
  for (const conflict of [
    project("SITE", 2, { isBot: true, locations: [] }),
    project("other", 2, {}, { id: "PLACE-SITE" }),
    project("other", 2, {}, { projectId: "site" }),
    project("other", 2, {}, { folderPath: folder.folderPath })
  ]) {
    assert.deepEqual(localProjects(info, { projects: [site, conflict] }), [])
  }
})

test("conflicting checkout owners, case aliases and reused IDs block just their folder", () => {
  const projects = [project("site", 1), project("fresh", 2)]
  const row = { id: "one", path: "/private/site", projectId: "site", serverId: info.id }
  const fresh = { id: "fresh", name: "fresh", git: false, locations: 1, worktree: false }
  for (const checkouts of [
    [{ ...row, id: "not/valid" }],
    [{ ...row, projectId: "other" }],
    [{ ...row, serverId: null }],
    [{ ...row, serverId: "SERVER" }],
    [row, { ...row, id: "two" }],
    [row, { ...row, id: "ONE", path: "/elsewhere" }]
  ]) {
    assert.deepEqual(localProjects(info, { projects, checkouts }), [fresh])
  }
  const checkouts = [
    row,
    { ...row, id: "past", projectId: "other", retiredAt: date(3) },
    { ...row, id: "foreign", projectId: "other", serverId: "remote" }
  ]
  assert.deepEqual(localProjects(info, { projects, checkouts }), [
    fresh,
    { id: "site", name: "site", git: false, locations: 1, worktree: false }
  ])
})

test("worktree requires the primary's local Git flag and exact newWorktree default", () => {
  const worktree = { defaultRunLocation: "newWorktree" }
  const git = { isGitRepository: true }
  const plain = project("plain", 1, { ...worktree, repoKey, isGitRepository: true })
  plain.locations.unshift({ ...plain.locations[0], ...git, id: "remote", serverId: "elsewhere" })
  const projects = [
    plain,
    project("copy", 2, { ...worktree, repoKey }, git),
    project("missing", 3, {}, git),
    project("directory", 4, { defaultRunLocation: "projectDirectory" }, git),
    project("future", 5, { defaultRunLocation: "new-worktree" }, git)
  ]
  assert.deepEqual(localProjects(info, { projects }), [
    { id: "future", name: "future", git: true, locations: 1, worktree: false },
    { id: "directory", name: "directory", git: true, locations: 1, worktree: false },
    { id: "missing", name: "missing", git: true, locations: 1, worktree: false },
    { id: "plain", name: "plain", git: false, locations: 2, worktree: false }
  ])
})

test("the 128 choice limit applies after ranking and finding primaries in the full list", () => {
  const projects = Array.from({ length: 129 }, (_, index) => project("p" + index, 3))
  projects.unshift(project("mirror", 4, { repoKey }))
  projects.push(project("primary", 1, { repoKey }))
  const workspaces = [workspace("last", "p128", 10)]

  const choices = localProjects(info, { projects, workspaces })
  assert.equal(choices.length, 128)
  assert.deepEqual(choices.slice(0, 2), [
    { id: "p128", name: "p128", git: false, locations: 1, worktree: false },
    { id: "primary", name: "primary", git: false, locations: 2, worktree: false }
  ])
  assert.equal(choices.at(-1).id, "p125")
})
