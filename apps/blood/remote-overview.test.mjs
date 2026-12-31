import assert from "node:assert/strict"
import test from "node:test"
import { setTimeout } from "node:timers/promises"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { exampleOverview } from "./remote-overview-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { studio } from "./sandbox-fixture.mjs"

async function inStudio(t) {
  const f = await studio(t)
  const { relay, launch, page } = await f.open()
  const result = await launch()
  assert.equal(result.delivery, "accepted")
  const room = f.fleet.resolve(page.key)
  return { ...f, relay, id: result.workspace.home.id, room, nav: f.data.nav }
}

async function prepare(t, connect = activeOffice) {
  const f = await connect(t)
  const mock = exampleOverview(f.data)
  const work = f.room.snapshot().workspaces[0]
  async function poll(line) {
    for (let i = 0; i < 100; i++) {
      const result = await f.relay(line)
      assert.equal(result.route, line)
      if (!result.waiting) return result
      await setTimeout(2)
    }
    throw new Error("No reply to inspector request")
  }
  t.after(() => {
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
  })
  return {
    ...f,
    ...mock,
    work,
    poll,
    info: "info:" + work.home.folder,
    overview: "@overview:" + f.id
  }
}

for (const [name, connect] of [
  ["machine", activeOffice],
  ["sandbox", inStudio]
]) {
  test(
    "project info loads the connected " + name + " folder and its measured size",
    mac,
    async (t) => {
      const f = await prepare(t, connect)
      const result = await f.poll(f.info)
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.equal(result.details.project, "Lake Studio")
      assert.match(result.details.size, /MB/)
      assert.ok(f.reads.includes("workspaces/" + f.work.id + "/size"))
      assert.deepEqual(f.writes, [])
    }
  )
  test(
    "the " + name + " inspector scopes task output and Stop to the active chat",
    mac,
    async (t) => {
      const f = await prepare(t, connect)
      const result = await f.poll(f.overview)
      assert.equal(result.ok, true, JSON.stringify(result))
      const [task] = result.overview.tasks
      assert.ok(task?.can_stop && task.has_output, JSON.stringify(result))
      const output = "@task-output:" + f.id + ":" + task.id
      const stop = "@end-task:" + f.id + ":" + task.id
      assert.equal((await f.poll(output)).task_output.output, f.output.lines.join("\n"))
      assert.deepEqual(f.writes, [])
      assert.equal((await f.poll(stop)).ok, true)
      assert.equal((await f.poll(stop)).ok, false)
      assert.deepEqual(f.writes, [
        { route: "sessions/" + f.id + "/tasks/checks%3A1/stop", body: 0 }
      ])
    }
  )
  test(
    "the " + name + " inspector verifies usage before and after reading context",
    mac,
    async (t) => {
      const f = await prepare(t, connect)
      const page = await f.relay(f.id)
      assert.ok(page.usage_key, JSON.stringify(Object.keys(page)))
      assert.equal(page.token_usage.total, 17954)
      const result = await f.poll("@usage:" + f.id + ":" + page.usage_key + ":1")
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.equal(result.metrics.context.total, 21913)
      assert.ok(result.metrics.limits)
      assert.doesNotMatch(JSON.stringify(result), /internal-note|sample\.test|sample-account/)
      assert.deepEqual(f.writes, [])
    }
  )
  test("machine stats reference only the connected " + name, mac, async (t) => {
    const f = await prepare(t, connect)
    const result = await f.poll("@machine-stats:1")
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.machine_stats.uptime, 4200)
    assert.ok(f.reads.includes("machine/stats"))
    assert.deepEqual(f.writes, [])
  })
}
test("the inspector accepts canonical task output and stop routes only", () => {
  for (const path of ["sessions/chat/tasks/bg%3A1", "workspaces/test/exec-tasks/abc"]) {
    assert.equal(remoteRoute(path + "/stop", "POST"), true)
    assert.equal(remoteRoute(path + "/output", "GET"), true)
    assert.equal(remoteRoute(path + "/stop", "GET"), false)
    assert.equal(remoteRoute(path + "/output", "POST"), false)
    assert.equal(remoteRoute(path + "/stop?all", "POST"), false)
    assert.equal(remoteRoute(path + "/other/output", "GET"), false)
  }
  for (const id of ["%2f", "%", "..", "%2E", "%41", "a%3ab", "a:b", "", ".test", "b".repeat(129)]) {
    assert.equal(remoteRoute("sessions/id/tasks/" + id + "/stop", "POST"), false)
    assert.equal(remoteRoute("workspaces/id/exec-tasks/" + id + "/output", "GET"), false)
  }
  assert.equal(remoteRoute("machine/stats", "POST"), false)
  assert.equal(remoteRoute("harnesses/a/accounts", "PATCH"), false)
})
test(
  "an assigned folder cannot be used after the remote project changes during a size read",
  mac,
  async (t) => {
    const f = await prepare(t)
    const get = f.data.get
    f.data.get = async (path) => {
      const response = await get(path)
      if (path.endsWith("/size")) f.nav.projects[0].createdAt = "2026-11-02T10:00:00.000Z"
      return response
    }
    const reply = await f.poll(f.info)
    assert.equal(reply.ok, false)
    assert.equal(reply.details, undefined)
  }
)
test("a remote folder belongs only to its issuing workspace", mac, async (t) => {
  const f = await prepare(t)
  const other = await prepare(t)
  const reply = await other.poll(f.info)
  assert.equal(reply.ok, false)
  assert.ok(!other.reads.some((path) => path.endsWith("/size")))
  assert.equal((await f.poll(f.info)).ok, true)
})

test("an obsolete chat loses its remote task handles without sending a stop", mac, async (t) => {
  const f = await prepare(t)
  const { tasks } = (await f.poll(f.overview)).overview
  const id = tasks[0].id
  f.nav.sessions[0].createdAt = "2026-11-02T10:00:00.000Z"
  assert.equal((await f.poll("@end-task:" + f.id + ":" + id)).ok, false)
  assert.deepEqual(f.writes, [])
})
test("a reassigned provider account cannot receive the previous usage query", mac, async (t) => {
  const f = await prepare(t)
  const page = await f.relay(f.id)
  assert.ok(page.usage_key)
  f.data.page.session.harnessAccountId = "different"
  const result = await f.poll("@usage:" + f.id + ":" + page.usage_key + ":1")
  assert.equal(result.ok, false)
  assert.ok(!f.reads.some((route) => route.endsWith("/context") || route.endsWith("/usage-limits")))
})
test("executor tasks use their own routes and drop foreign sessions", mac, async (t) => {
  const f = await prepare(t)
  const exec = {
    taskId: "build",
    sessionId: f.id,
    description: "Build preview",
    command: "swift build",
    machine: { machineId: "worker", name: "Builder" },
    startedAt: f.task.startedAt
  }
  f.exec.items = [exec, { ...exec, taskId: "elsewhere", sessionId: "unverified" }]
  const response = await f.poll(f.overview)
  const tasks = response.overview.tasks.filter((task) => task.kind === "exec")
  assert.equal(tasks.length, 1, JSON.stringify(response))
  const [task] = tasks
  assert.equal(task.machine, "Builder")
  const path = "workspaces/" + f.work.id + "/exec-tasks/build"
  const output = await f.poll("@task-output:" + f.id + ":" + task.id)
  assert.equal(output.task_output.output, "Compiling UI")
  assert.equal((await f.poll("@end-task:" + f.id + ":" + task.id)).ok, true)
  assert.deepEqual(f.writes, [{ route: path + "/stop", body: 0 }])
})
test("the child pill and the Info card agree about existing remote chat tabs", mac, async (t) => {
  const f = await prepare(t)
  const [session] = f.nav.sessions
  const child = {
    ...session,
    id: "design-review",
    createdBy: "agent",
    agentSessionId: "design-agent",
    createdByAgentId: f.id,
    createdByAgentMachineId: session.serverId,
    title: "UI review"
  }
  f.nav.sessions.push(child)
  f.nav.panes.push({
    ...f.nav.panes[0],
    id: "review-pane",
    resourceId: child.id,
    title: child.title
  })
  f.nav.eventCursor++
  const stage = await f.room.prepare(false)
  stage.apply()
  const result = await f.poll(f.overview)
  const { family } = await f.relay(f.id)
  assert.ok(family)
  assert.deepEqual(result.overview.children, family.children)
  assert.equal(family.children.length, 1)
  const [row] = family.children
  assert.equal(row.id, child.id)
  assert.equal(row.title, child.title)
  assert.equal(row.available, true)
  assert.equal(row.manage, undefined)
  assert.deepEqual(f.writes, [])
})
