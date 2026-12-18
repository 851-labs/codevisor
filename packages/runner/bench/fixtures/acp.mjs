import assert from "node:assert/strict"
import { createInterface } from "node:readline"

const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
const respond = (id, result) => send({ id, result })
const sessionId = "primary"
const configOptions = [
  {
    id: "model",
    category: "model",
    type: "select",
    name: "Model",
    currentValue: "small",
    options: [
      { value: "small", name: "Small" },
      { value: "large", name: "Large" }
    ]
  }
]
const update = (payload) =>
  send({ method: "session/update", params: { sessionId, update: payload } })
const text = (value) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } })

let authenticated = false
let pending
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  if (id === "approval") {
    assert.equal(result.outcome.outcome, "selected")
    text("selected " + result.outcome.optionId + " ✓")
    respond(pending, { stopReason: "end_turn" })
    continue
  }
  switch (method) {
    case "initialize":
      assert.equal(params.protocolVersion, 1)
      assert.equal(params.clientInfo.name, "Codevisor")
      respond(id, {
        protocolVersion: 1,
        agentInfo: { name: "fixture", version: "1.0.0" },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true },
          mcpCapabilities: { http: true }
        },
        authMethods: [{ id: "test-key", name: "Token" }]
      })
      break
    case "authenticate":
      assert.equal(params.methodId, "test-key")
      authenticated = true
      respond(id, {})
      break
    case "session/new":
      assert(authenticated)
      assert.equal(params.mcpServers[0].type, "http")
      assert.equal(params.mcpServers[0].name, "tools")
      respond(id, { sessionId, configOptions })
      break
    case "session/load":
      assert.equal(params.sessionId, sessionId)
      respond(id, { configOptions })
      break
    case "session/set_config_option":
      assert.equal(params.configId, "model")
      configOptions[0].currentValue = params.value
      respond(id, { configOptions })
      break
    case "session/prompt":
      assert.equal(params.sessionId, sessionId)
      pending = id
      if (params.prompt[0].text === "crash") {
        text("before exit")
        process.stdout.end(() => process.exit(1))
        break
      }
      if (params.prompt[0].text === "check model") {
        text("model " + configOptions[0].currentValue)
        respond(id, { stopReason: "end_turn" })
        break
      }
      if (params.prompt[0].text === "hold") {
        text("before cancel")
        break
      }
      send({
        id: "approval",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "t1", title: "Change mode?", kind: "switch_mode" },
          options: [
            { optionId: "yes", name: "Allow", kind: "allow_once" },
            { optionId: "no", name: "Deny", kind: "reject_once" }
          ]
        }
      })
      break
    case "session/cancel":
      assert.equal(params.sessionId, sessionId)
      respond(pending, { stopReason: "cancelled" })
      break
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: "Unknown method" } })
      break
  }
}
