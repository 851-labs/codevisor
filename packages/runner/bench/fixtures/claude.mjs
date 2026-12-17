import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"

const args = process.argv.slice(2)
const option = (name) => {
  const idx = args.indexOf(name)
  if (idx >= 0) return args[idx + 1]
  return args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1)
}
const sessionId = option("--session-id") ?? option("--resume")
assert(sessionId)
assert.equal(option("--input-format"), "stream-json")
assert.equal(option("--output-format"), "stream-json")
assert(args.includes("--include-partial-messages"))
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n")
const emit = (value) => send({ uuid: randomUUID(), session_id: sessionId, ...value })
let ask
let pending
let queued
let withdrawal
const confirmWithdrawal = () => {
  if (!queued || !withdrawal) return
  assert.equal(withdrawal.request.message_uuid, queued.uuid)
  send({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: withdrawal.request_id,
      response: { cancelled: true }
    }
  })
}
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line)
  if (frame.type === "control_request") {
    if (frame.request.subtype === "set_permission_mode") ask = frame.request.mode === "default"
    if (frame.request.subtype === "cancel_async_message") {
      withdrawal = frame
      confirmWithdrawal()
      continue
    }
    let response = {}
    if (frame.request.subtype === "initialize") {
      assert(Object.keys(frame.request.hooks).length > 0)
      response = {
        commands: [],
        agents: [],
        models: [{ value: "test", displayName: "Test", description: "Test" }],
        account: {},
        output_style: "default",
        available_output_styles: []
      }
    }
    send({
      type: "control_response",
      response: { subtype: "success", request_id: frame.request_id, response }
    })
    continue
  }
  if (frame.type === "user" && ask) {
    if (pending) {
      queued = frame
      confirmWithdrawal()
      continue
    }
    pending = frame
    send({
      type: "control_request",
      request_id: "permission",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "echo test" },
        tool_use_id: "test-tool"
      }
    })
    continue
  }
  if (frame.type === "control_response" && frame.response.request_id === "permission") {
    assert.equal(frame.response.response.behavior, "deny")
    assert(withdrawal && queued)
  } else if (frame.type !== "user") continue
  const text = process.pid + " " + (option("--resume") ?? "new")
  emit({
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      id: randomUUID(),
      role: "assistant",
      model: "test",
      content: [{ type: "text", text }]
    }
  })
  emit({
    type: "result",
    subtype: "success",
    result: text,
    is_error: false,
    user_message_uuid: pending?.uuid ?? frame.uuid,
    usage: { input_tokens: 1, output_tokens: 1 },
    num_turns: 1,
    total_cost_usd: 0
  })
}
