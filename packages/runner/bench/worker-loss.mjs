import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const lossProbe = ({ pid, mode, agent, phase }) => {
  assert.equal(mode, "kit")
  assert.equal(pid, process.env.TEST_DEV_PID, "choose the disposable dev server explicitly")
  assert(["idle", "inflight"].includes(phase) || (agent === "claude-code" && phase === "early"))
  let target
  let peer
  let signalled = false
  let continued = false
  const identify = (workers) => {
    if (workers.length === 1) {
      target = workers[0]
      return
    }
    peer = workers.find((id) => id !== target)
    assert(peer && workers.includes(target) && peer !== target)
  }
  const terminate = async (inspect) => {
    const current = inspect(2)
    assert(!signalled && current.includes(target) && current.includes(peer) && target !== peer)
    assert(Number.isSafeInteger(target) && target > 1)
    signalled = true
    process.kill(target, "SIGKILL")
    const deadline = performance.now() + 5000
    while (inspect().includes(target)) {
      assert(performance.now() < deadline, "trial worker did not exit")
      await delay(25)
    }
    assert(inspect().includes(peer), "peer worker exited")
  }
  const recovery = agent === "claude-code" && phase === "inflight"
  const continuation = (bytes, output, model) => {
    if (!bytes.includes("Your previous process was interrupted and restarted.")) return false
    assert(recovery && signalled && !continued, "unexpected continuation")
    continued = true
    const messages = JSON.stringify(JSON.parse(bytes).messages)
    assert(messages.includes("harness-bench session=0001 turn=0002"))
    assert(!messages.includes("harness-bench session=0002"))
    assert.equal(
      messages.match(/replay:harness-bench-0001/g)?.length,
      3,
      "lost or duplicated input"
    )
    answerContinuation(output, model)
    return true
  }
  const verify = (activity) => {
    const idle = phase === "idle"
    assert.equal(continued, recovery)
    assert(signalled)
    assert(Number.isSafeInteger(activity.attach) && activity.attach >= 2)
    assert.deepEqual(activity, {
      start: 2,
      prompt: 6,
      close: 2,
      release: idle ? 3 : 2,
      attach: activity.attach,
      ...(idle && { resume: 1 }),
      ...(recovery && { recover: 1 })
    })
  }
  const finish = (current) => {
    assert(current.includes(peer))
    assert(!current.includes(target))
    const replacement = current.some((id) => id !== peer)
    if (phase === "idle" || recovery) assert(replacement)
    if (phase === "early") assert(!replacement)
    return { loss: phase, peerRetained: true, replacement, continued }
  }
  return { identify, terminate, continuation: recovery ? continuation : undefined, verify, finish }
}

const answerContinuation = (output, model) => {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1_recovered",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 0 }
      }
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "resumed worker" }
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 8 }
    },
    { type: "message_stop" }
  ]
  output.writeHead(200, { "Content-Type": "text/event-stream" })
  output.end(
    events
      .map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
      .join("")
  )
}

const savedInput = (home, turn) => {
  const root = join(home, ".claude", "projects")
  return readdirSync(root, { recursive: true }).some((file) => {
    if (!file.endsWith(".jsonl")) return false
    return readFileSync(join(root, file), "utf8")
      .split("\n")
      .slice(0, -1)
      .some((line) => {
        if (!line.includes(turn)) return false
        const entry = JSON.parse(line)
        return entry.type === "user" && entry.uuid === turn && !entry.isSidechain
      })
  })
}

const waitForSavedInput = async (home, turn) => {
  const deadline = performance.now() + 3000
  while (!savedInput(home, turn)) {
    assert(performance.now() < deadline, "Claude did not save the interrupted input")
    await delay(20)
  }
}

export { lossProbe, savedInput, waitForSavedInput }
