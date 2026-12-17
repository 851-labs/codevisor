import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { json } from "node:stream/consumers"

const tool = {
  name: "bench_echo",
  description: "Return a deterministic receipt for this session and turn.",
  inputSchema: {
    type: "object",
    properties: { session: { type: "integer" }, turn: { type: "integer" } },
    required: ["session", "turn"],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
}
const pad = (value) => String(value).padStart(4, "0")

const gatewayFor = async (sessions, turns) => {
  const token = randomUUID()
  const paths = Array.from({ length: sessions }, () => "/mcp/gateway?gateway=" + randomUUID())
  const calls = new Set()
  let failure

  const respond = async (input, output) => {
    if (input.method !== "POST") {
      output.writeHead(405, { Allow: "POST" })
      output.end()
      return
    }
    if (input.headers.authorization !== "Bearer " + token) {
      output.writeHead(401)
      output.end()
      return
    }
    const chat = paths.indexOf(input.url) + 1
    assert(chat, "unknown gateway")
    const { id, method, params } = await json(input)
    if (id === undefined) {
      output.writeHead(202)
      output.end()
      return
    }
    const reply = (data) => {
      output.writeHead(200, { "Content-Type": "application/json" })
      output.end(JSON.stringify({ jsonrpc: "2.0", id, ...data }))
    }
    switch (method) {
      case "initialize":
        return reply({
          result: {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "bench", version: "1.0.0" }
          }
        })
      case "ping":
        return reply({ result: {} })
      case "tools/list":
        return reply({ result: { tools: [tool] } })
      case "tools/call": {
        assert.equal(params.name, tool.name)
        const { session, turn } = params.arguments
        assert.deepEqual(params.arguments, { session, turn })
        assert.equal(session, chat, "tool reached the wrong chat gateway")
        assert(Number.isInteger(turn) && turn >= 1 && turn <= turns)
        const text = "bench-receipt-" + pad(session) + "-" + pad(turn)
        assert(!calls.has(text), "duplicate tool call")
        calls.add(text)
        return reply({ result: { content: [{ type: "text", text }] } })
      }
      default:
        return reply({ error: { code: -32601, message: "Method not found" } })
    }
  }

  const server = createServer((input, output) => {
    void respond(input, output).catch((error) => {
      failure ??= error
      output.writeHead(400)
      output.end()
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    gateways: paths.map((path) => ({
      name: "bench",
      url: "http://127.0.0.1:" + server.address().port + path,
      bearerToken: token
    })),
    count() {
      if (failure) throw failure
      assert.equal(calls.size, sessions * turns, "missing tool call")
      return calls.size
    },
    close: () => server.close()
  }
}

export { gatewayFor }
