import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, request } from "node:http"
import { buffer } from "node:stream/consumers"

const titlePrompt = /^User's first message:\nreplay:harness-bench-(\d+)$/

const respond = async (input, output, url, titles, sessions, models) => {
  assert.equal(input.method, "POST")
  assert.equal(input.url, "/v1/responses")
  const bytes = await buffer(input)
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
  const relay = request(url + "/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": bytes.length }
  })
  const response = once(relay, "response")
  relay.end(bytes)
  const [upstream] = await response
  assert.equal(upstream.statusCode, 200, "unexpected model request during replay")
  output.writeHead(200, upstream.headers)
  upstream.pipe(output)
}

const titleProxy = async (url, sessions) => {
  const titles = new Set()
  const models = new Set()
  let failure
  const server = createServer((input, output) => {
    void respond(input, output, url, titles, sessions, models).catch((error) => {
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
      return { titles: titles.size, model: [...models][0] }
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
