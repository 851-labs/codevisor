import assert from "node:assert/strict"
import test from "node:test"

import { lossProbe } from "./worker-loss.mjs"

const config = { pid: String(process.pid), mode: "kit", agent: "gemini", phase: "idle" }
const setup = (t) => {
  const previous = process.env.TEST_DEV_PID
  process.env.TEST_DEV_PID = config.pid
  t.after(() => {
    if (previous === undefined) delete process.env.TEST_DEV_PID
    else process.env.TEST_DEV_PID = previous
  })
  return t.mock.method(process, "kill", () => true)
}

test("a worker-loss check refuses a mismatched server, shared worker or replaced target", async (t) => {
  const stop = setup(t)
  assert.throws(() => lossProbe({ ...config, pid: "wrong" }), /choose the disposable dev server/)
  assert.throws(() => lossProbe({ ...config, mode: "shared" }))
  const probe = lossProbe(config)
  probe.identify([42])
  assert.throws(() => probe.identify([42, 42]))
  probe.identify([42, 43])
  await assert.rejects(probe.terminate(() => [44, 43]))
  await assert.rejects(probe.terminate(() => [42, 44]))
  assert.equal(stop.mock.callCount(), 0)
})

test("a lost idle worker must resume exactly once without disturbing its sibling", async (t) => {
  const stop = setup(t)
  const probe = lossProbe(config)
  probe.identify([42])
  probe.identify([43, 42])
  const inspect = () => (stop.mock.callCount() ? [43] : [42, 43])
  await probe.terminate(inspect)
  assert.deepEqual(
    stop.mock.calls.map((call) => call.arguments),
    [[42, "SIGKILL"]]
  )
  assert.throws(() => probe.finish([43]))
  assert.throws(() => probe.finish([42, 43]))
  assert.throws(() => probe.finish([44]))
  assert(probe.finish([43, 44]).peerRetained)
  const activity = { start: 2, prompt: 6, release: 3, resume: 1, close: 2, attach: 8 }
  probe.verify(activity)
  for (const invalid of [{ resume: 2 }, { start: 3 }, { prompt: 7 }, { release: 2 }])
    assert.throws(() => probe.verify({ ...activity, ...invalid }))
})

test("a single protocol continuation may only include the interrupted chat's own inputs", async (t) => {
  const stop = setup(t)
  const probe = lossProbe({ ...config, agent: "claude-code", phase: "inflight" })
  probe.identify([42])
  probe.identify([42, 43])
  await probe.terminate(() => (stop.mock.callCount() ? [43] : [42, 43]))
  const output = { writeHead: t.mock.fn(), end: t.mock.fn() }
  const history = Buffer.from(
    JSON.stringify({
      messages: [
        "replay:harness-bench-0001",
        "harness-bench session=0001 turn=0001",
        "replay:harness-bench-0001",
        "harness-bench session=0001 turn=0002",
        "replay:harness-bench-0001",
        "Your previous process was interrupted and restarted."
      ]
    })
  )
  assert.equal(probe.continuation(Buffer.from("regular prompt"), output, "model"), false)
  assert.equal(probe.continuation(history, output, "model"), true)
  assert.match(output.end.mock.calls[0].arguments[0], /resumed worker/)
  assert.throws(() => probe.continuation(history, output, "model"), /unexpected continuation/)
  probe.verify({ start: 2, prompt: 6, release: 2, recover: 1, close: 2, attach: 8 })
})

test("an early Claude crash cannot continue from missing history", async (t) => {
  const stop = setup(t)
  assert.throws(() => lossProbe({ ...config, phase: "early" }))
  const probe = lossProbe({ ...config, agent: "claude-code", phase: "early" })
  probe.identify([42])
  probe.identify([43, 42])
  await probe.terminate(() => (stop.mock.callCount() ? [43] : [42, 43]))
  const activity = { start: 2, prompt: 6, release: 2, close: 2, attach: 7 }
  probe.verify(activity)
  assert.throws(() => probe.verify({ ...activity, recover: 1 }))
  assert.throws(() => probe.finish([43, 44]))
  assert.deepEqual(probe.finish([43]), {
    loss: "early",
    peerRetained: true,
    replacement: false,
    continued: false
  })
})
