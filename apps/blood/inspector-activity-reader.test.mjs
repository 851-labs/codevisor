import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { activityServer } from "./inspector-activity-fixture.mjs"
import { mutations, pipe } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const local = { skip: process.platform === "win32" }
const sessionTask = "/v1/sessions/" + sessionId + "/tasks/preview%3Aridge-loop"
const commands = "/v1/workspaces/workspace/exec-tasks"
const execTask = commands + "/summit-samples"
const stopPreview = "POST " + sessionTask + "/stop"
const stopComparison = "POST " + execTask + "/stop"

async function inspect(t, mode = "interactive") {
  const server = await activityServer(t)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  assert.equal(client.snapshot.inspect_activity, true)
  const open = await pipe(t, client.open)
  const { home } = client.snapshot.workspaces[0]
  assert.equal(home.id, sessionId)
  const chat = await open(home.id)
  assert.equal(chat.ok, true)
  assert.equal(chat.route, home.id)

  const overview = await readOverview(open, home.id)
  return { ...server, open, overview, chat }
}

test(
  "Show in Chat can match the public tool inside a recent activity group without opening output",
  local,
  async (t) => {
    for (const mode of ["read-only", "interactive"]) {
      const server = await inspect(t, mode)
      const route = server.chat.lines.at(-1).detail
      const result = await server.open(route)
      assert.equal(result.ok, true)
      const calls = result.steps.flatMap((step) => (step.labels.length ? step.labels : [step]))
      assert.equal(calls[1].tool_id, "render-chart")
      assert.equal(calls[1].tool_id, server.overview.tasks[0].tool_id)
      assert.deepEqual(outputReads(server), [])
      assert.deepEqual(mutations(server), [])
    }
  }
)

async function poll(open, route) {
  const signal = AbortSignal.timeout(10000)
  let reply = await open(route)
  if (!route.startsWith("@end-task:")) assert.equal(reply.waiting, true, route)
  while (reply.waiting) {
    assert.deepEqual(reply, { route, ok: true, waiting: true })
    await setImmediate(undefined, { signal })
    reply = await open(route)
  }
  return reply
}

async function readOverview(open, id) {
  const route = "@overview:" + id
  const { overview, ...reply } = await poll(open, route)
  assert.deepEqual(reply, { route, ok: true })
  return overview
}

function outputReads(server) {
  return server.requests.filter((request) => request.endsWith("/output"))
}

function taskRoute(action, task, owner = sessionId) {
  return "@" + action + ":" + owner + ":" + task.id
}

function checkTasks(server, canStop) {
  const { tasks } = server.overview
  assert.deepEqual(
    tasks.map((row) => [row.kind, row.title, row.status, row.has_output, row.can_stop]),
    [
      ["session", "Render chart previews", "running", true, canStop],
      ["exec", "Check summit markers", "running", true, canStop]
    ]
  )
  assert.notEqual(tasks[0].id, tasks[1].id)
  const wire = JSON.stringify(server.overview)
  for (const field of [server.task.id, server.exec.taskId, server.exec.outputPath])
    assert.ok(!wire.includes(field))
  assert.deepEqual(outputReads(server), [])
}

async function checkOutput(open, task, output) {
  const route = taskRoute("task-output", task)
  assert.deepEqual(await poll(open, route), {
    route,
    ok: true,
    task_output: { output, status: "running", truncated: false }
  })
}

async function readOutputs(server) {
  const [preview, comparison] = server.overview.tasks
  await checkOutput(
    server.open,
    preview,
    "Ridge Loop · 8.2 km\nLight preview ready\nRendering dark preview…"
  )
  assert.deepEqual(outputReads(server), ["GET " + sessionTask + "/output"])

  await checkOutput(
    server.open,
    comparison,
    "Loaded 864 elevation samples\nChecking 12 summit markers…"
  )
  assert.deepEqual(outputReads(server), [
    "GET " + sessionTask + "/output",
    "GET " + execTask + "/output"
  ])
  assert.deepEqual(mutations(server), [])
}

test("opening the child pane links back to the selected home chat", local, async (t) => {
  const { open, overview, child } = await inspect(t, "read-only")
  assert.equal(overview.parent, undefined)
  assert.deepEqual(overview.children, [
    {
      id: child.id,
      title: "Review compact labels",
      kind: "agent",
      status: "working",
      available: true,
      harness: "codex"
    }
  ])

  const [review] = overview.children
  const chat = await open(review.id)
  assert.equal(chat.ok, true)
  assert.equal(chat.route, child.id)
  assert.match(chat.lines[0].text, /distance labels/)
  assert.deepEqual(await readOverview(open, review.id), {
    parent: {
      id: sessionId,
      title: "Elevation profile",
      kind: "agent",
      status: "waiting",
      available: true,
      harness: "codex"
    },
    children: [],
    tasks: []
  })
})

test("read-only shows both outputs on demand and rejects explicit stops", local, async (t) => {
  const server = await inspect(t, "read-only")
  checkTasks(server, false)
  await readOutputs(server)

  for (const task of server.overview.tasks) {
    const route = taskRoute("end-task", task)
    assert.deepEqual(await poll(server.open, route), { route, ok: false })
  }
  assert.deepEqual(mutations(server), [])
})

test(
  "after reading output, interactive stops consume each ID once on its own 204 endpoint",
  local,
  async (t) => {
    const server = await inspect(t)
    checkTasks(server, true)
    await readOutputs(server)

    for (const task of server.overview.tasks) {
      const route = taskRoute("end-task", task)
      assert.deepEqual(await poll(server.open, route), { route, ok: true })
      assert.deepEqual(await poll(server.open, route), { route, ok: false })
    }
    assert.deepEqual(mutations(server), [stopPreview, stopComparison])
  }
)

test("the child pane cannot use the home chat’s task IDs", local, async (t) => {
  const server = await inspect(t)
  const [preview, comparison] = server.overview.tasks
  const output = taskRoute("task-output", preview, server.child.id)
  const stop = taskRoute("end-task", comparison, server.child.id)
  assert.deepEqual(await poll(server.open, output), { route: output, ok: false })
  assert.deepEqual(await poll(server.open, stop), { route: stop, ok: false })
  assert.deepEqual(outputReads(server), [])
  assert.deepEqual(mutations(server), [])
})

async function rejectStop(server, task, endpoint, response) {
  const route = taskRoute("end-task", task)
  const confirm = server.routes[endpoint]
  server.routes[endpoint] = () => response
  assert.deepEqual(await poll(server.open, route), { route, ok: false })

  server.routes[endpoint] = confirm
  assert.deepEqual(await poll(server.open, route), { route, ok: false })
}

for (const status of [200, 201, 202, 205]) {
  test(
    "HTTP " + status + " leaves both stops unconfirmed and consumes their IDs",
    local,
    async (t) => {
      const server = await inspect(t)
      const [preview, comparison] = server.overview.tasks
      const response = status === 205 ? { status } : { status, body: { ok: true } }
      await rejectStop(server, preview, stopPreview, response)
      await rejectStop(server, comparison, stopComparison, response)
      assert.deepEqual(mutations(server), [stopPreview, stopComparison])
    }
  )
}

for (const action of ["task-output", "end-task"]) {
  test(action + " rechecks the owners of both tasks before dispatch", local, async (t) => {
    const server = await inspect(t)
    const [preview, comparison] = server.overview.tasks
    const before = server.requests.length
    server.exec.sessionId = server.child.id
    const command = taskRoute(action, comparison)
    assert.deepEqual(await poll(server.open, command), { route: command, ok: false })
    assert.ok(server.requests.slice(before).includes("GET " + commands))

    const after = server.requests.length
    setSession(server, { agentSessionId: "revised-profile" })
    const render = taskRoute(action, preview)
    assert.deepEqual(await poll(server.open, render), { route: render, ok: false })
    assert.ok(server.requests.slice(after).includes("GET /v1/sessions/" + sessionId))
    assert.deepEqual(outputReads(server), [])
    assert.deepEqual(mutations(server), [])
  })
}
