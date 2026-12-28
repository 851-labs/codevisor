import assert from "node:assert/strict"
import { test } from "node:test"

import { projectRegistration } from "./project-registration.mjs"

const path = "/work/Site"
const createdAt = "2026-02-01T00:00:00Z"
const later = "2026-02-02T00:00:00Z"
const identity = Object.freeze([9n, 12n, 9007199254740993n])
const selection = Object.freeze({ path, identity })
const repoKey = "git.example/team/site"

test("uses the fresh navigation and sends only the explicitly selected path", async () => {
  const f = fixture()
  f.receipt.locations[0].isGitRepository = true
  const result = await f.register(selection)
  assert.deepEqual(f.calls, ["navigation", ["projects", { folderPath: path }], "navigation"])
  assert.deepEqual([...new Set(f.inspections)], [path])
  assert.deepEqual(result, { navigation: f.after, project: "Site" })
  assert.equal(result.navigation, f.after)
})

test("reuses an eligible existing local project without posting", async () => {
  const f = fixture()
  f.before.projects = [project("Site", { origin: "imported" })]
  f.before.sessions = [{ id: "chat", serverId: "local", projectId: "Site" }]
  f.before.checkouts = [checkout()]
  assert.deepEqual(await f.register(selection), { navigation: f.before, project: "Site" })
  assert.deepEqual(f.calls, ["navigation"])
})

test("requires writable callbacks, a local machine and a frozen selection", async () => {
  for (const options of [
    { post: undefined },
    { inspect: undefined },
    { get: undefined },
    { info: { kind: "remote", id: "local", machineId: "mac" } },
    { info: { kind: "local", id: "local", machineId: "" } },
    { info: { kind: "local", id: "../bad", machineId: "mac" } }
  ]) {
    const f = fixture(options)
    await rejects(f.register(selection))
    assert.deepEqual(f.calls, [])
  }

  const f = fixture()
  for (const input of [
    { ...selection },
    Object.freeze({ path, identity: [9n, 12n] }),
    Object.freeze({ path, identity: [9n, 12n, 1] }),
    Object.freeze({ path: "/work/../Site", identity }),
    Object.freeze({ path: "/", identity })
  ]) {
    await rejects(f.register(input))
  }
  assert.deepEqual(f.calls, [])
})

test("blocks changes during the first read for new and existing projects", async () => {
  for (const projects of [[], [project()]]) {
    for (const change of [
      (f) => (f.info.id = "other"),
      (f) => (f.info.machineId = "other"),
      (f) => (f.info.kind = "remote"),
      (f) => (f.disk = [9n, 12n, 9007199254740992n])
    ]) {
      const f = fixture()
      f.before.projects = projects
      f.read = () => change(f)
      await rejects(f.register(selection))
      assert.deepEqual(f.calls, ["navigation"])
    }
  }
})

test("inspection failures cannot leak paths or supply registration flags", async () => {
  const f = fixture({
    inspect() {
      throw Object.assign(new Error(path), { pending: true, unlisted: true })
    }
  })
  await rejects(f.register(selection))
  assert.deepEqual(f.calls, [])
})

test("does not write on a delta, incomplete snapshot or invalid cursor", async () => {
  for (const patch of [
    { deleted: [] },
    { sessions: null },
    { checkouts: undefined },
    { projects: [{ id: "partial" }] },
    { eventCursor: undefined },
    { eventCursor: -1 },
    { eventCursor: 1.5 },
    { eventCursor: Number.MAX_SAFE_INTEGER + 1 },
    { machineId: "other" }
  ]) {
    const f = fixture()
    Object.assign(f.before, patch)
    await rejects(f.register(selection))
    assert.deepEqual(f.calls, ["navigation"])
  }
})

test("ambiguous, foreign and ineligible folder claims never authorize a new project", async () => {
  for (const projects of [
    [project(), project("SITE")],
    [project(), project("other", {}, { id: "PLACE-SITE" })],
    [project(), project("other", {}, { folderPath: path })],
    [project("Site", {}, { projectId: "SITE" })],
    [project("Site", {}, { serverId: "LOCAL" })],
    [project("Site", {}, { serverId: "remote" })],
    [project("Site", {}, { retiredAt: later })],
    [project("Site", {}, { deletedAt: later })],
    [project("Site", { serverId: "remote" })],
    [project("Site", { isScratch: true })],
    [project("Site", { isBot: true })],
    [project("Site", { isArchived: true })],
    [project("Site", { isCloning: true })],
    [project("Site", { origin: "imported" })],
    [project("Site", { name: "/private/site" })]
  ]) {
    const f = fixture()
    f.before.projects = projects
    await rejects(f.register(selection))
    assert.deepEqual(f.calls, ["navigation"])
  }
})

test("requires any checkout claim to be unique, current, unmanaged and owned", async () => {
  for (const checkouts of [
    [checkout({ projectId: "other" })],
    [checkout({ serverId: "remote" })],
    [checkout({ worktreeId: "managed" })],
    [checkout({ worktreeName: "branch" })],
    [checkout({ retiredAt: later })],
    [checkout(), checkout({ id: "second" })],
    [checkout(), checkout({ id: "CHECKOUT", path: "/elsewhere" })]
  ]) {
    const f = fixture()
    f.before.projects = [project()]
    f.before.checkouts = checkouts
    await rejects(f.register(selection))
    assert.deepEqual(f.calls, ["navigation"])
  }
  const f = fixture()
  f.before.checkouts = [checkout()]
  await rejects(f.register(selection))
  assert.deepEqual(f.calls, ["navigation"])
})

test("recovers from lost responses and even 4xx via a fresh exact read", async () => {
  for (const status of [undefined, 400, 409, 422, 503]) {
    const f = fixture()
    f.write = () => {
      throw Object.assign(new Error(path), { status })
    }
    assert.deepEqual(await f.register(selection), { navigation: f.after, project: "Site" })
    assert.deepEqual(f.calls, ["navigation", ["projects", { folderPath: path }], "navigation"])
  }
})

test("GET-only retries pin the original path and bigint identity", async () => {
  const f = fixture()
  const parts = [...identity]
  f.write = () => {
    throw Object.assign(new Error(path), { status: 400 })
  }
  f.after.projects = []
  await rejects(f.register(Object.freeze({ path, identity: parts })), { pending: true })
  parts[1]++
  await rejects(f.register(Object.freeze({ path: "/work/other", identity })), { pending: true })
  f.disk = parts
  await rejects(f.register(Object.freeze({ path, identity: parts })), { pending: true })
  assert.equal(f.calls.length, 3)

  f.disk = identity
  await rejects(f.register(selection), { pending: true })
  f.after.projects = [project()]
  f.after.eventCursor++
  assert.equal((await f.register(selection)).project, "Site")
  f.after.projects = []
  await rejects(f.register(selection), { pending: true })
  assert.deepEqual(f.calls.slice(3), ["navigation", "navigation", "navigation"])
})

test("requires cursor advancement after POST and rejects later regressions", async () => {
  const f = fixture()
  f.after.eventCursor = f.before.eventCursor
  await rejects(f.register(selection), { pending: true })
  f.after.eventCursor = 20
  f.after.projects = []
  await rejects(f.register(selection), { pending: true })
  f.after.projects = [project()]
  f.after.eventCursor = 19
  await rejects(f.register(selection), { pending: true })
  f.after.eventCursor = 21
  assert.equal((await f.register(selection)).project, "Site")
  assert.deepEqual(f.calls.slice(2), Array(4).fill("navigation"))
})

test("a contradictory receipt cannot be discarded on retry", async () => {
  for (const receipt of [
    null,
    project("Site", {}, { folderPath: "/work/other" }),
    project("Site", {}, { serverId: "remote" }),
    project("Site", { isBot: true }),
    project("Site", { locations: [] })
  ]) {
    const f = fixture()
    f.receipt = receipt
    await rejects(f.register(selection), { pending: true })
    await rejects(f.register(selection), { pending: true })
    assert.equal(f.calls.filter(Array.isArray).length, 1)
  }
})

test("binds the receipt before a failed refresh and rejects replaced registrations", async () => {
  const f = fixture()
  f.read = () => {
    if (f.posted) throw new Error(path)
  }
  await rejects(f.register(selection), { pending: true })
  f.read = undefined
  for (const replacement of [
    project("site", {}, { folderPath: path }),
    project("Site", { createdAt: later }),
    project("Site", { name: "Changed" }),
    project("Site", {}, { id: "replacement" }),
    project("Site", {}, { createdAt: later }),
    project("Site", {}, { retiredAt: later })
  ]) {
    f.after.projects = [replacement]
    await rejects(f.register(selection), { pending: true })
  }
  f.after.projects = [project()]
  assert.equal((await f.register(selection)).project, "Site")
  assert.equal(f.calls.filter(Array.isArray).length, 1)
})

test("a lost receipt cannot reuse a preexisting project or location ID", async () => {
  for (const prior of [project("SITE"), project("other", {}, { id: "PLACE-SITE" })]) {
    const f = fixture()
    f.before.projects = [prior]
    f.write = () => {
      throw new Error(path)
    }
    await rejects(f.register(selection), { pending: true })
    assert.equal(f.calls.filter(Array.isArray).length, 1)
  }
})

test("rejects replacement of a confirmed project after a lost receipt", async () => {
  const f = fixture()
  f.write = () => {
    throw new Error(path)
  }
  assert.equal((await f.register(selection)).project, "Site")
  f.after.projects = [project("new", {}, { folderPath: path })]
  f.after.eventCursor++
  await rejects(f.register(selection), { pending: true })
  assert.equal(f.calls.filter(Array.isArray).length, 1)
})

test("binds the first observed registration even when the final disk check fails", async () => {
  const f = fixture()
  f.write = () => {
    throw new Error(path)
  }
  f.read = () => {
    if (f.posted) f.disk = [9n, 14n, identity[2]]
  }
  await rejects(f.register(selection), { pending: true })
  f.read = undefined
  f.disk = identity
  f.after.projects = [project("Site", {}, { id: "replacement" })]
  await rejects(f.register(selection), { pending: true })
  assert.equal(f.calls.filter(Array.isArray).length, 1)
})

test("rechecks ownership and checkout claims after submission", async () => {
  for (const change of [
    (f) => (f.info.machineId = "replacement"),
    (f) => (f.after.checkouts = [checkout({ worktreeName: "managed" })]),
    (f) => f.after.projects.push(project("duplicate", {}, { folderPath: path })),
    (f) => (f.after.projects[0].isCloning = true)
  ]) {
    const f = fixture()
    f.read = () => {
      if (f.posted) change(f)
    }
    await rejects(f.register(selection), { pending: true })
    assert.equal(f.calls.filter(Array.isArray).length, 1)
  }
})

test("rejects overlap during both preflight and submission", async () => {
  for (const phase of ["read", "write"]) {
    const f = fixture()
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    f[phase] = () => {
      entered.resolve()
      return release.promise
    }
    const first = f.register(selection)
    await entered.promise
    try {
      await rejects(f.register(selection), { pending: phase === "write" })
    } finally {
      release.resolve()
    }
    assert.equal((await first).project, "Site")
    assert.deepEqual(f.calls, ["navigation", ["projects", { folderPath: path }], "navigation"])
  }
})

test("distinguishes a registered group member without selecting the representative", async () => {
  const f = fixture()
  const primary = project("base", { repoKey })
  const member = project("Site", { repoKey, createdAt: later })
  f.before.projects = [primary]
  f.receipt = structuredClone(member)
  f.after.projects = [primary, member]
  await rejects(f.register(selection), { unlisted: true, pending: true })
  f.after.projects = [member]
  assert.equal((await f.register(selection)).project, "Site")
  assert.equal(f.calls.filter(Array.isArray).length, 1)
})

test("reports an existing project beyond the catalog limit without writing", async () => {
  const f = fixture()
  const newer = Array.from({ length: 128 }, (_, i) => project("p" + i, { createdAt: later }))
  f.before.projects = [...newer, project()]
  await rejects(f.register(selection), { unlisted: true })
  assert.deepEqual(f.calls, ["navigation"])
})

async function rejects(result, { pending = false, unlisted = false } = {}) {
  await assert.rejects(result, (error) => {
    assert.equal(error.constructor, Error)
    assert.equal(error.message, "Could not verify project registration")
    assert.equal(error.cause, undefined)
    assert.equal(error.pending === true, pending)
    assert.equal(error.unlisted === true, unlisted)
    return true
  })
}

function project(id = "Site", fields = {}, location = {}) {
  const place = {
    id: "place-" + id,
    projectId: id,
    serverId: "local",
    folderPath: "/work/" + id,
    createdAt,
    ...location
  }
  return { id, name: id, origin: "codevisor", createdAt, locations: [place], ...fields }
}

function checkout(fields = {}) {
  return { id: "checkout", projectId: "Site", serverId: "local", path, createdAt, ...fields }
}

function snapshot(eventCursor, projects) {
  return { eventCursor, projects, sessions: [], workspaces: [], panes: [], checkouts: [] }
}

function fixture(options = {}) {
  const f = {
    info: { kind: "local", id: "local", machineId: "mac" },
    disk: identity,
    before: snapshot(10, []),
    after: snapshot(11, [project()]),
    receipt: project(),
    inspections: [],
    calls: []
  }
  function inspect(folder) {
    f.inspections.push(folder)
    return [...f.disk]
  }
  async function get(route) {
    f.calls.push(route)
    await f.read?.()
    return f.posted ? f.after : f.before
  }
  async function post(route, body) {
    f.calls.push([route, body])
    f.posted = true
    await f.write?.()
    return f.receipt
  }
  const controller = projectRegistration({ info: f.info, get, post, inspect, ...options })
  return Object.assign(f, controller)
}
