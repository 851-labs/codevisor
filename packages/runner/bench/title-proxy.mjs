import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, request } from "node:http"
import { buffer } from "node:stream/consumers"

const titlePrompt = /^User's first message:\nreplay:harness-bench-(\d+)$/

const respond = async (input, output, url, titles, sessions, models, searches) => {
  assert.equal(input.method, "POST")
  assert.equal(input.url, "/v1/responses")
  let bytes = await buffer(input)
  const body = JSON.parse(bytes)
  const match = titlePrompt.exec(body.input.at(-1)?.content?.[0]?.text)
  if (match) {
    const id = Number(match[1])
    assert(id >= 1 && id <= sessions && !titles.has(id))
    assert.equal(body.text?.format?.schema?.properties?.title?.type, "string")
    titles.add(id)
    output.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" })
    output.end(titleReply(id, body.model))
    return
  }

  models.add(body.model)
  if (searches && !body.tools?.some((t) => t.name === "mcp__bench")) {
    const found = body.input.findLast((m) => m.type === "tool_search_output")
    if (found) {
      assert.equal(found.status, "completed")
      assert(found.tools.some((tool) => tool.name === "mcp__bench"))
      body.tools.push(...found.tools)
      bytes = Buffer.from(JSON.stringify(body))
    } else {
      assert(body.tools.some((t) => t.type === "tool_search"))
      const id = body.input.at(-1).content[0].text
      assert(/^replay:harness-bench-\d{4}$/.test(id))
      assert(!searches.has(id))
      searches.add(id)
      output.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" })
      const response = { id: "resp_search_" + searches.size, object: "response", model: body.model }
      const item = {
        type: "tool_search_call",
        call_id: "search_" + searches.size,
        execution: "client",
        arguments: { query: "bench_echo", limit: 1 }
      }
      output.end(
        [
          {
            type: "response.created",
            response: { ...response, status: "in_progress", output: [] }
          },
          { type: "response.output_item.done", output_index: 0, item },
          {
            type: "response.completed",
            response: { ...response, status: "completed", output: [item] }
          }
        ]
          .map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n")
          .join("")
      )
      return
    }
  }
  const relay = request(url + "/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": bytes.length }
  })
  const response = once(relay, "response")
  relay.end(bytes)
  const [upstream] = await response
  if (upstream.statusCode !== 200) upstream.resume()
  assert.equal(upstream.statusCode, 200, "unexpected model request during replay")
  output.writeHead(200, upstream.headers)
  if (!upstream.complete) output.once("close", () => upstream.destroy())
  upstream.pipe(output)
}

const titleProxy = async (url, sessions, workload, bundledModels) => {
  const searches = workload === "mcp" ? new Set() : undefined
  const titles = new Set()
  const models = new Set()
  let failure
  const server = createServer((input, output) => {
    if (bundledModels && input.method === "GET" && input.url.split("?")[0] === "/v1/models") {
      output.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": bundledModels.length,
        ETag: '"bundled"'
      })
      output.end(bundledModels)
      return
    }
    void respond(input, output, url, titles, sessions, models, searches).catch((error) => {
      failure ??= error
      output.writeHead(400)
      output.end()
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    base: "http://127.0.0.1:" + server.address().port + "/v1",
    result: () => {
      if (failure) throw failure
      assert.equal(models.size, 1, "model changed during replay")
      return { titles: titles.size, searches: searches?.size ?? 0, model: [...models][0] }
    },
    close: () => server.close()
  }
}

const titleReply = (id, model) => {
  const text = JSON.stringify({ title: "Benchmark " + id })
  const item = {
    id: "msg_title_" + id,
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }]
  }
  const response = {
    id: "resp_title_" + id,
    object: "response",
    status: "completed",
    model,
    output: [item]
  }
  return [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] }
    },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      delta: text
    },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response }
  ]
    .map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
    .join("")
}

export { titleProxy }
