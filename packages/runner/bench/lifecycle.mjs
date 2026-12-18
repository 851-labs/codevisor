import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const checkActivity = (row) => {
  const { activity, sessions, workload, harness, layer = "runner" } = row
  assert(activity && typeof activity === "object", "missing session manager evidence")
  if (harness === "regular" || harness === "wire" || harness === "shared-wire") {
    assert.deepEqual(activity, {}, "control went through the session manager")
    return
  }
  if (workload === "idle") {
    const evicted = sessions - 1
    assert.deepEqual(
      activity,
      {
        start: sessions,
        prompt: 2 * sessions,
        resume: evicted,
        release: sessions + evicted,
        close: sessions
      },
      "expected one resident and three restored chats"
    )
    return
  }
  const server = layer === "server"
  const cancel = workload === "cancel"
  const reopens = !server && !cancel
  const bindings = sessions * (reopens ? 2 : 1)
  const expected = {
    start: sessions,
    prompt: sessions * (server ? 3 : 5),
    release: bindings,
    close: bindings
  }
  if (cancel) {
    expected.cancel = 1
    expected.prompt = sessions * 2
  }
  if (reopens) expected.resume = sessions
  if (server) {
    assert(
      Number.isSafeInteger(activity.attach) && activity.attach >= sessions,
      "missing session reattachments"
    )
    expected.attach = activity.attach
  }
  assert.deepEqual(activity, expected, "unexpected session manager lifecycle")
}

const watchActivity = (dir, runner, agent, mode, sessions) => {
  const file = join(dir, "kit-activity-" + runner + ".jsonl")
  const read = () => readFileSync(file, "utf8").trim().split("\n")
  const initial = read()
  assert.equal(JSON.parse(initial[0]).runner, Number(runner), "missing runner probe")
  return async () => {
    const end = performance.now() + 5000
    for (;;) {
      const result = {}
      for (const line of read().slice(initial.length)) {
        const packet = JSON.parse(line)
        assert.equal(packet.agent, agent, "another agent was running")
        for (const [event, count] of Object.entries(packet.counts))
          result[event] = (result[event] ?? 0) + count
      }
      if (mode === "regular" || result.close >= sessions || performance.now() >= end) return result
      await delay(20)
    }
  }
}

const expectedWorkers = ({ harness, agent, workload, sessions, layer }) => {
  if (harness.startsWith("shared")) return 1
  if (workload === "idle" && harness === "kit") return 1
  if (agent === "opencode" && workload !== "mcp" && layer !== "server") return 1
  return sessions
}

export { checkActivity, expectedWorkers, watchActivity }
