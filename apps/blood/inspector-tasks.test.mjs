import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, createdAt, later, sessionId, setSession } from "./delivery-fixture.mjs"
import { inspectorTasks } from "./inspector-tasks.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"

const info = { id: "local", machineId: "my-mac" }
const session = "sessions/" + sessionId
const commands = "workspaces/workspace/exec-tasks"
const taskPath = session + "/tasks/bg-1"
const execPath = commands + "/bg-1"

function fixture({ live = true } = {}) {
  const { navigation, detail } = chat()
  const { routes } = projectNavigation(info, navigation)
  const task = {
    id: "bg-1",
    description: "Run unit tests",
    status: "running",
    taskType: "local_bash",
    command: "bun test --token secret-arg",
    startedAt: createdAt,
    toolUseId: "tool-1",
    canStop: true,
    hasOutput: true
  }
  const exec = {
    taskId: task.id,
    sessionId,
    description: "Build app",
    command: "swift build",
    machine: { machineId: "remote", name: "Mac Studio" },
    startedAt: later,
    outputPath: "/private/output"
  }
  detail.backgroundTasks = [task]
  const remote = { items: [exec] }
  const replies = new Map([
    ["navigation", navigation],
    [session, detail],
    [commands, remote],
    [taskPath + "/output", { lines: ["first", "second"] }],
    [execPath + "/output", { lines: ["third"] }]
  ])
  const reads = []
  const writes = []
  async function get(path) {
    reads.push(path)
    const response = replies.get(path)
    if (typeof response === "function") return response()
    if (!response) throw new Error("Unavailable")
    return structuredClone(response)
  }
  async function post(path, body) {
    writes.push([path, body])
    return replies.get(path)?.()
  }
  const options = { info, routes, get, post: live ? post : undefined, verifyTab }
  const api = inspectorTasks(options)
  const list = () => api.list(sessionId)
  const apply = (id, action) => api.action({ route: sessionId, id, action })
  const output = (id) => apply(id, "output")
  const stop = (id) => apply(id, "stop")
  return {
    api,
    options,
    list,
    output,
    stop,
    navigation,
    detail,
    routes,
    replies,
    reads,
    writes,
    task,
    exec,
    remote
  }
}

test("lists session then workspace tasks with distinct stable keys and no implicit output", async () => {
  const f = fixture()
  const rows = await f.list()
  assert.deepEqual(f.reads, ["navigation", session, commands])
  const [a, b] = rows
  assert.notEqual(a.id, b.id)
  assert.deepEqual(rows, [
    {
      id: a.id,
      title: "Run unit tests",
      description: "Run unit tests",
      status: "running",
      kind: "session",
      started_ms: Date.parse(createdAt),
      can_stop: true,
      has_output: true,
      command: "bun",
      machine: "",
      tool_id: "tool-1"
    },
    {
      id: b.id,
      title: "Build app",
      description: "Build app",
      status: "running",
      kind: "exec",
      started_ms: Date.parse(later),
      can_stop: true,
      has_output: true,
      command: "swift",
      machine: "Mac Studio",
      tool_id: ""
    }
  ])
  assert.doesNotMatch(JSON.stringify(rows), /bg-1|secret-arg|private|native-thread/)
  assert.deepEqual(await f.list(), rows)
  const other = inspectorTasks(f.options)
  assert.notEqual((await other.list(sessionId))[0].id, a.id)
  assert.deepEqual(await other.action({ route: sessionId, id: a.id, action: "stop" }), {
    ok: false
  })
  assert.deepEqual(f.writes, [])
})

test("normalizes live, terminal and unknown states and respects both capability flags", async () => {
  const f = fixture()
  const cases = [
    ["Pending", "pending", true],
    [" PAUSED ", "paused", true],
    ["completed", "completed", false],
    ["failed", "failed", false],
    ["killed", "killed", false],
    ["stopped", "stopped", false],
    ["canceled", "cancelled", false],
    ["cancelled", "cancelled", false],
    ["private-state", "unknown", false]
  ]
  f.detail.backgroundTasks = cases.map(([status], index) => ({
    ...f.task,
    id: "task-" + index,
    status
  }))
  f.replies.delete(commands)
  f.detail.backgroundTasks[1].id = "provider:job.1"
  const rows = await f.list()
  assert.deepEqual(
    rows.map((row) => [row.status, row.can_stop]),
    cases.map((item) => item.slice(1))
  )
  for (const row of rows.filter((item) => !item.can_stop)) {
    assert.deepEqual(await f.stop(row.id), { ok: false })
  }
  assert.deepEqual(await f.stop(rows[1].id), { ok: true })
  assert.deepEqual(f.writes.pop(), [session + "/tasks/provider%3Ajob.1/stop", undefined])
  f.detail.backgroundTasks = [
    { id: "bg", taskType: "monitor", description: "Watch", status: "running" }
  ]
  const [minimal] = await f.list()
  assert.equal(minimal.started_ms, 0)
  assert.equal(minimal.can_stop, false)
  assert.equal(minimal.has_output, false)
  assert.deepEqual(await f.output(minimal.id), { ok: false })
  assert.deepEqual(f.writes, [])
})

test("redacts command-derived labels, paths, credentials and local machine names", async () => {
  const f = fixture()
  f.exec.command = "node " + "argument ".repeat(10)
  f.exec.description = f.exec.command.slice(0, 80)
  f.exec.machine.machineId = info.machineId
  f.task.command = "/private/bin/run --password hunter2"
  for (const description of [
    "/private/path",
    "Run --key hunter2",
    "Password hunter2",
    "Deploy hunter2",
    "C:\\Users\\name",
    "<codevisor-context>hidden",
    "x".repeat(1000)
  ]) {
    f.task.description = description
    const [task, exec] = await f.list()
    assert.equal(task.title, "Background command")
    assert.equal(task.description, task.title)
    assert.equal(task.command, "")
    assert.equal(exec.title, "Background command")
    assert.equal(exec.machine, "")
  }
})

test("rejects unissued routes and keys, extra fields and unrecognized operations before I/O", async () => {
  const f = fixture()
  assert.deepEqual(await f.api.list("../invalid"), [])
  assert.deepEqual(await f.stop(f.task.id), { ok: false })
  assert.deepEqual(f.reads, [])
  const [{ id }] = await f.list()
  f.reads.length = 0
  const valid = { route: sessionId, id, action: "stop" }
  for (const request of [
    null,
    {},
    Object.create(valid),
    { ...valid, action: "restart" },
    { ...valid, route: "other" },
    { ...valid, id: "bg-1" },
    { ...valid, path: execPath }
  ]) {
    assert.deepEqual(await f.api.action(request), { ok: false })
  }
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.writes, [])
})

test("read-only tasks can fetch output on demand and never offer stop", async () => {
  const f = fixture({ live: false })
  const [task, exec] = await f.list()
  assert.ok(!task.can_stop && !exec.can_stop)
  assert.deepEqual(await f.stop(exec.id), { ok: false })
  f.reads.length = 0
  assert.deepEqual(await f.output(task.id), {
    ok: true,
    output: "first\nsecond",
    status: "running",
    truncated: false
  })
  assert.deepEqual(await f.output(exec.id), {
    ok: true,
    output: "third",
    status: "running",
    truncated: false
  })
  assert.deepEqual(f.reads, [
    "navigation",
    session,
    taskPath + "/output",
    "navigation",
    session,
    commands,
    execPath + "/output"
  ])
})

test("output preserves a bounded UTF-8 tail and rejects malformed or hidden data", async () => {
  const f = fixture()
  const [{ id }] = await f.list()
  const reply = (value) => f.replies.set(taskPath + "/output", value)
  for (const response of [
    { lines: ["hidden"], metadata: { private: true } },
    { lines: ["<codevisor-quote>"] },
    { lines: [{ text: "value" }] },
    { lines: ["a\u0000b"] },
    { lines: "bad" }
  ]) {
    reply(response)
    assert.deepEqual(await f.output(id), { ok: false })
  }
  reply({ lines: ["discard", ...Array(50).fill("keep")] })
  const tail = await f.output(id)
  assert.equal(tail.truncated, true)
  assert.equal(tail.output, Array(50).fill("keep").join("\n"))
  reply({ lines: ["😀".repeat(5000), "ok"] })
  const bytes = await f.output(id)
  assert.equal(bytes.truncated, true)
  assert.equal(bytes.output, "😀".repeat(4095) + "\nok")
})

test("public tasks survive alongside private, nested, duplicate and malformed records", async () => {
  const f = fixture()
  const bad = [
    { private: true },
    { metadata: { _meta: { hidden: true } } },
    { parentToolCallId: "parent" },
    { toolUseId: "../private" },
    { id: "../bad" },
    { description: { text: "value" } },
    { startedAt: "invalid" },
    { id: "duplicate" },
    { id: "duplicate", hidden: true }
  ]
  f.detail.backgroundTasks.push(
    ...bad.map((patch, index) => ({ ...f.task, id: "bad-" + index, ...patch }))
  )
  f.remote.items.push(
    { ...f.exec, taskId: "nested", machine: { ...f.exec.machine, hidden: true } },
    { ...f.exec, taskId: "unknown", sessionId: "foreign" }
  )
  assert.deepEqual(
    (await f.list()).map((row) => row.title),
    ["Run unit tests", "Build app"]
  )
  f.remote.items.push({ ...f.exec, sessionId: "foreign" })
  assert.deepEqual(
    (await f.list()).map((row) => row.kind),
    ["session"]
  )
})

test("both actions require current, public navigation and a matching session page", async () => {
  for (const change of [
    (f) => f.navigation.panes.splice(0),
    (f) => (f.navigation.workspaces[0].isArchived = true),
    (f) => (f.navigation.sessions[0].metadata = { private: true }),
    (f) => (f.navigation.sessions[0].createdByAgentId = "parent"),
    (f) => (f.detail.session.workspaceId = "other"),
    (f) => (f.detail.session.checkoutId = "other"),
    (f) => (f.detail.session.cwd = "/other"),
    (f) => (f.detail.session.isArchived = true),
    (f) => (f.detail.session._meta = { metadata: { hidden: true } }),
    (f) => (f.detail.items[0].sessionId = "other"),
    (f) => (f.detail.hasNewer = true),
    (f) => (f.detail.backgroundTasksPrivate = true),
    (f) => (f.detail.session.agentSessionId = "other")
  ]) {
    const f = fixture()
    const [task, exec] = await f.list()
    change(f)
    assert.deepEqual(await f.stop(exec.id), { ok: false })
    assert.deepEqual(await f.output(task.id), { ok: false })
    assert.deepEqual(await f.list(), [])
    assert.deepEqual(f.writes, [])
    assert.ok(!f.reads.some((path) => path.endsWith("/output")))
  }
})

test("a changed observation cannot authorize a stop even when the task ID and label match", async () => {
  for (const change of [
    (f) => (f.task.command = "bun test --token another"),
    (f) => (f.task.startedAt = later),
    (f) => (f.task.toolUseId = "other"),
    (f) => (f.task.status = "paused"),
    (f) => (f.task.canStop = false),
    (f) => f.navigation.eventCursor--,
    (f) => f.detail.eventCursor--,
    (f) => setSession(f, { agentSessionId: "other" }),
    (f) => f.routes.set(sessionId, { ...f.routes.get(sessionId) })
  ]) {
    const f = fixture()
    const [{ id }] = await f.list()
    change(f)
    assert.deepEqual(await f.stop(id), { ok: false })
    assert.deepEqual(f.writes, [])
  }
})

test("fresh exec membership is mandatory for both actions", async () => {
  for (const change of [
    (f) => (f.exec.machine.machineId = "other"),
    (f) => (f.exec.sessionId = "other"),
    (f) => f.remote.items.splice(0),
    (f) => f.remote.items.push(f.exec),
    (f) => f.replies.delete(commands)
  ]) {
    for (const operation of ["stop", "output"]) {
      const f = fixture()
      const [, { id }] = await f.list()
      change(f)
      assert.deepEqual(await f[operation](id), { ok: false })
      assert.deepEqual(f.writes, [])
      assert.ok(!f.reads.includes(execPath + "/output"))
    }
  }
})

test("stops each observed task exactly once using its own 204 endpoint", async () => {
  const f = fixture()
  const [task, exec] = await f.list()
  assert.deepEqual(await Promise.all([f.stop(task.id), f.stop(task.id)]), [
    { ok: true },
    { ok: false }
  ])
  assert.deepEqual(await f.stop(exec.id), { ok: true })
  assert.deepEqual(await f.stop(exec.id), { ok: false })
  assert.deepEqual(f.writes, [
    [taskPath + "/stop", undefined],
    [execPath + "/stop", undefined]
  ])
})

test("lost or unexpected stop confirmation consumes the key until a new explicit observation", async () => {
  for (const response of [
    () => {
      throw new Error("lost")
    },
    () => ({ ok: true })
  ]) {
    const f = fixture()
    const [{ id }] = await f.list()
    f.replies.set(taskPath + "/stop", response)
    assert.deepEqual(await f.stop(id), { ok: false })
    const [fresh] = await f.list()
    assert.notEqual(fresh.id, id)
    assert.deepEqual(await f.stop(id), { ok: false })
    assert.equal(f.writes.length, 1)
  }
})

test("closing a chat during revalidation prevents dispatch and discards late output", async () => {
  const f = fixture()
  const [task, exec] = await f.list()
  const pending = Promise.withResolvers()
  const reached = Promise.withResolvers()
  const wait = () => {
    reached.resolve()
    return pending.promise
  }
  f.replies.set(taskPath + "/output", wait)
  const output = f.output(task.id)
  await reached.promise
  f.replies.set(commands, () => {
    f.routes.clear()
    return f.remote
  })
  assert.deepEqual(await f.stop(exec.id), { ok: false })
  pending.resolve({ lines: ["late"] })
  assert.deepEqual(await output, { ok: false })
  assert.deepEqual(f.writes, [])
})

test("a workspace command from a visible sibling cannot be replayed through a second tab", async () => {
  const f = fixture()
  const sibling = "sibling"
  const summary = { ...f.detail.session, id: sibling, agentSessionId: "agent-two" }
  f.navigation.sessions.push(summary)
  f.navigation.panes.push({ ...f.navigation.panes[0], resourceId: sibling, id: "pane-two" })
  f.routes.set(sibling, projectNavigation(info, f.navigation).routes.get(sibling))
  f.replies.set("sessions/" + sibling, {
    ...f.detail,
    session: summary,
    items: [],
    backgroundTasks: []
  })
  f.exec.sessionId = sibling
  const [, command] = await f.list()
  const [second] = await f.api.list(sibling)
  const stop = (id) => f.api.action({ route: sibling, id, action: "stop" })
  assert.deepEqual(await stop(command.id), { ok: false })
  assert.deepEqual(await f.stop(command.id), { ok: true })
  assert.deepEqual(await stop(second.id), { ok: false })
  assert.equal(f.writes.length, 1)
  f.navigation.sessions[1].hidden = true
  assert.deepEqual(
    (await f.list()).map((row) => row.kind),
    ["session"]
  )
})

test("a late refresh never restores a replaced observation or reissues a pending stop", async () => {
  const f = fixture()
  const [{ id }] = await f.list()
  const stale = Promise.withResolvers()
  f.replies.set("navigation", () => stale.promise)
  const old = f.list()
  f.replies.set("navigation", f.navigation)
  f.task.startedAt = later
  const [next] = await f.list()
  stale.resolve(f.navigation)
  assert.deepEqual(await old, [])
  assert.deepEqual(await f.stop(id), { ok: false })

  const posted = Promise.withResolvers()
  const pending = Promise.withResolvers()
  f.replies.set(taskPath + "/stop", () => {
    posted.resolve()
    return pending.promise
  })
  const result = f.stop(next.id)
  await posted.promise
  const refreshing = f.list()
  pending.resolve()
  assert.deepEqual(await result, { ok: true })
  assert.deepEqual(
    (await refreshing).map((row) => row.kind),
    ["exec"]
  )
  assert.deepEqual(await f.stop(next.id), { ok: false })
})

test("both sources are bounded and ambiguous IDs outside the displayed slice stay unavailable", async () => {
  const f = fixture()
  const rows = Array.from({ length: 80 }, (_, index) => index)
  f.detail.backgroundTasks = rows.map((i) => ({
    ...f.task,
    id: "task-" + i,
    description: "Test " + i
  }))
  f.detail.backgroundTasks.push(f.detail.backgroundTasks[0])
  f.remote.items = rows.map((i) => ({ ...f.exec, taskId: "cmd-" + i }))
  const tasks = await f.list()
  assert.equal(tasks.length, 128)
  assert.equal(tasks[0].title, "Test 1")
  assert.equal(tasks[64].kind, "exec")
  assert.equal(new Set(tasks.map((row) => row.id)).size, tasks.length)
})
