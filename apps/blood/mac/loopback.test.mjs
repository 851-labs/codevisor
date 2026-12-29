import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { Readable } from "node:stream"
import { test } from "node:test"

import { fetch } from "./loopback.mjs"

function get(options = {}) {
  return { signal: new AbortController().signal, redirect: "error", ...options }
}

async function local(t, respond) {
  const server = createServer(respond)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return "http://127.0.0.1:" + server.address().port
}

test("reader sends only to the literal loopback service with explicit cancellation", async (t) => {
  let requests = 0
  const origin = await local(t, (_, res) => {
    requests++
    res.end()
  })
  for (const url of [
    origin + "/",
    origin + "/v1//files",
    origin + "/v1/files#part",
    origin.replace("127.0.0.1", "localhost") + "/v1/files",
    origin.replace("127.0.0.1", "127.1") + "/v1/files",
    origin.replace("http:", "https:") + "/v1/files",
    origin.replace("//", "//name@") + "/v1/files"
  ])
    await assert.rejects(fetch(url, get()), /Unsupported local request/)
  const url = origin + "/v1/health"
  for (const options of [{ redirect: "follow" }, { signal: undefined }, { method: "CONNECT" }])
    await assert.rejects(fetch(url, get(options)), /Unsupported local request/)
  for (const header of ["Authorization", "Forwarded", "Cookie", "HOST", "Proxy-Authorization"])
    await assert.rejects(
      fetch(url, get({ headers: { [header]: "example" } })),
      /Unsupported local header/
    )
  await assert.rejects(fetch(url, get({ signal: AbortSignal.abort() })), { name: "AbortError" })
  assert.equal(requests, 0)
})

test("reader returns JSON and respects no content on deletion", async (t) => {
  const requests = []
  const origin = await local(t, async (req, res) => {
    const chunks = []
    for await (const b of req) chunks.push(b)
    requests.push([
      req.method,
      req.url,
      req.headers["content-type"],
      Buffer.concat(chunks).toString()
    ])
    if (req.method === "DELETE") res.writeHead(204).end()
    else res.writeHead(202, { "Content-Type": "application/json" }).end('{"accepted":true}')
  })
  const data = JSON.stringify({ text: "é\nx" })
  const reply = await fetch(
    origin + "/v1/sessions/example/prompt",
    get({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: data
    })
  )
  assert.equal(reply.status, 202)
  assert.equal(reply.headers.get("content-type"), "application/json")
  assert.deepEqual(await reply.json(), { accepted: true })
  const done = await fetch(origin + "/v1/queue/item", get({ method: "DELETE" }))
  assert.equal(done.status, 204)
  assert.equal(done.body, null)
  assert.deepEqual(requests, [
    ["POST", "/v1/sessions/example/prompt", "application/json", data],
    ["DELETE", "/v1/queue/item", undefined, ""]
  ])
})

test("streamed file uploads retain binary boundaries, size and encoded filename", async (t) => {
  const requests = []
  const origin = await local(t, async (req, res) => {
    const chunks = []
    for await (const b of req) chunks.push(b)
    const input = Buffer.concat(chunks)
    requests.push([req.url, req.headers["content-length"], input])
    res.writeHead(201, { "Content-Length": input.length })
    res.end(input)
  })
  const bytes = Buffer.concat([Buffer.alloc(85000, 0x9f), Buffer.from([0, 255, 1, 10])])
  const path = "/v1/files?name=two%20parts%26symbols.png"
  const reply = await fetch(
    origin + path,
    get({
      method: "POST",
      headers: { "Content-Type": "image/png", "Content-Length": String(bytes.length) },
      body: Readable.from([bytes.subarray(0, 100), bytes.subarray(100)]),
      duplex: "half"
    })
  )
  assert.equal(reply.status, 201)
  assert.deepEqual(Buffer.from(await reply.arrayBuffer()), bytes)
  assert.deepEqual(requests, [[path, String(bytes.length), bytes]])
})

test("reader will not follow a redirect or switch the protocol of a local connection", async (t) => {
  const paths = []
  const origin = await local(t, (req, res) => {
    paths.push(req.url)
    if (req.url === "/v1/upgrade")
      res.writeHead(101, { Connection: "Upgrade", Upgrade: "test" }).end()
    else res.writeHead(307, { Location: "/v1/elsewhere" }).end()
  })
  await assert.rejects(fetch(origin + "/v1/health", get()), /redirect/)
  await assert.rejects(fetch(origin + "/v1/upgrade", get()), /protocol/)
  assert.deepEqual(paths, ["/v1/health", "/v1/upgrade"])
})

test("disconnect interrupts an in-progress event stream without waiting for another event", async (t) => {
  const closed = Promise.withResolvers()
  const origin = await local(t, (req, res) => {
    res.once("close", closed.resolve)
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.write("data: sample\n\n")
  })
  const controller = new AbortController()
  const response = await fetch(
    origin + "/v1/events?since=1",
    get({ signal: controller.signal, headers: { Accept: "text/event-stream" } })
  )
  const events = response.body.getReader()
  const chunk = await events.read()
  assert.equal(Buffer.from(chunk.value).toString(), "data: sample\n\n")
  const reading = events.read()
  controller.abort()
  await assert.rejects(reading)
  await closed.promise
})
