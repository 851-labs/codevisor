import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { Readable } from "node:stream"
import { text } from "node:stream/consumers"
import { test } from "node:test"

import { fetch, terminalEndpoint } from "./loopback.mjs"

const documentEndpoint = "/v1/fs/document"
const pathQuery = "?path=%2Frepo%2Fnotes.md"
const documentTarget = documentEndpoint + pathQuery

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

async function untouchedOrigin(t) {
  const requests = []
  const origin = await local(t, (req, res) => {
    requests.push([req.method, req.url])
    res.end()
  })
  t.after(() => assert.deepEqual(requests, []))
  return origin
}

async function assertPutRejected(input) {
  const request = fetch(input, get({ method: "PUT" }))
  await assert.rejects(request, /Unsupported local request/, String(input))
}

test("reader sends only to the literal loopback service with explicit cancellation", async (t) => {
  const origin = await untouchedOrigin(t)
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
})

test("document PUT preserves the encoded filename and versioned UTF-8 body", async (t) => {
  const requests = []
  const origin = await local(t, async (req, res) => {
    requests.push([req.method, req.url, req.headers["content-type"], await text(req)])
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"writable":true}')
  })
  const path = "/repo/Read #1 & λ+%.md"
  const target = documentEndpoint + "?" + new URLSearchParams({ path })
  const body = JSON.stringify({ content: "café\n", version: "a".repeat(64) })
  const response = await fetch(
    origin + target,
    get({ method: "PUT", headers: { "Content-Type": "application/json" }, body })
  )
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { writable: true })
  const encoded = "/v1/fs/document?path=%2Frepo%2FRead+%231+%26+%CE%BB%2B%25.md"
  assert.deepEqual(requests, [["PUT", encoded, "application/json", body]])
})

test("PUT rejects origin and route aliases before URL normalization", async (t) => {
  const origin = await untouchedOrigin(t)
  const url = origin + documentTarget
  for (const input of [
    new URL(url),
    url.replace("127.0.0.1", "localhost"),
    url.replace("127.0.0.1", "127.1"),
    url.replace("127.0.0.1", "192.0.2.1"),
    url.replace("http:", "https:"),
    url.replace("//", "//name@"),
    url.replace("127.0.0.1:", "127.0.0.1:0"),
    url + "#",
    url + "#part",
    url + "\n",
    origin + "/v1/sync/harnesses",
    origin + "/v1/fs/file" + pathQuery,
    origin + "/v1/fs/document/" + pathQuery,
    origin + "/v1/fs/%64ocument" + pathQuery,
    origin + "/v1/fs\\document" + pathQuery,
    origin + "/v1/fs/./document" + pathQuery,
    origin + "/v1/other/../fs/document" + pathQuery,
    origin + "/v1/other/%2e%2e/fs/document" + pathQuery
  ])
    await assertPutRejected(input)
})

test("document PUT requires one canonically encoded absolute file path", async (t) => {
  const origin = await untouchedOrigin(t)
  for (const query of [
    "",
    "?path",
    "?path=",
    "?other=%2Frepo%2Fnotes.md",
    "?%70ath=%2Frepo%2Fnotes.md",
    pathQuery + "&path=%2Frepo%2Fother.md",
    pathQuery + "&version=old",
    pathQuery + "&",
    "?path=/repo/notes.md",
    "?path=%2frepo%2fnotes.md",
    "?path=%2Frepo%2Ftwo%20words.md",
    "?path=%2Frepo%2Fbad%.md",
    "?path=%2Frepo%2Fbad%FF.md",
    "?path=notes.md",
    "?path=%2F",
    "?path=%2Frepo%2F",
    "?path=%2Frepo%2F%2Fnotes.md",
    "?path=%2Frepo%2F.%2Fnotes.md",
    "?path=%2Frepo%2F..%2Fnotes.md",
    "?path=%2Frepo%5Cnotes.md",
    "?path=%2Frepo%2Fbad%00.md",
    "?path=%2Frepo%2Fbad%0A.md"
  ])
    await assertPutRejected(origin + documentEndpoint + query)
})

test("document requests retain method, redirect, header and signal checks", async (t) => {
  const url = (await untouchedOrigin(t)) + documentTarget
  for (const method of ["put", "HEAD", "OPTIONS"])
    await assert.rejects(fetch(url, get({ method })), /Unsupported local request/, method)
  for (const options of [{ redirect: "follow" }, { signal: undefined }]) {
    const request = fetch(url, get({ method: "PUT", ...options }))
    await assert.rejects(request, /Unsupported local request/)
  }
  await assert.rejects(
    fetch(url, get({ method: "PUT", headers: { Host: "example" } })),
    /Unsupported local header/
  )
  await assert.rejects(fetch(url, get({ method: "PUT", signal: AbortSignal.abort() })), {
    name: "AbortError"
  })
})

test("GET still accepts URL objects and PATCH still reaches queue items", async (t) => {
  const origin = await local(t, (req, res) => res.end(req.method + " " + req.url))
  const read = await fetch(new URL(origin + documentTarget), get())
  assert.equal(await read.text(), "GET " + documentTarget)

  const item = "/v1/sessions/example/queue/item"
  const edit = await fetch(origin + item, get({ method: "PATCH" }))
  assert.equal(await edit.text(), "PATCH " + item)
})

test("reader returns JSON and respects no content on deletion", async (t) => {
  const requests = []
  const origin = await local(t, async (req, res) => {
    requests.push([req.method, req.url, req.headers["content-type"], await text(req)])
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
  await assert.rejects(fetch(origin + documentTarget, get({ method: "PUT" })), /redirect/)
  await assert.rejects(fetch(origin + "/v1/upgrade", get()), /protocol/)
  assert.deepEqual(paths, ["/v1/health", documentTarget, "/v1/upgrade"])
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

test("pane PUT accepts only canonical workspace and newly generated pane IDs", async (t) => {
  const id = "8fc9437f-ad03-4217-b094-e560fbe1aa95"
  const target = "/v1/workspaces/workspace/panes/" + id
  const calls = []
  const origin = await local(t, (req, res) => {
    calls.push([req.method, req.url])
    res.end("{}")
  })
  const response = await fetch(origin + target, get({ method: "PUT", body: "{}" }))
  assert.equal(response.status, 200)
  await response.json()
  for (const path of [
    target + "/close",
    target + "?",
    target + "?path=/tmp",
    target + "#fragment",
    target.replace(id, "pane"),
    target.replace(id, id.toUpperCase()),
    target.replace(id, id.replace("4217", "1217")),
    target.replace("workspace/", "%77orkspace/"),
    target.replace("workspace/", "other/../workspace/")
  ])
    await assertPutRejected(origin + path)
  assert.deepEqual(calls, [["PUT", target]])
})

test("bot sections sync accepts only the exact namespace and preserves the merge body", async (t) => {
  const requests = []
  const origin = await local(t, async (req, res) => {
    requests.push([req.method, req.url, await text(req)])
    res.writeHead(200).end("{}")
  })
  const path = "/v1/sync/bot-sections"
  const body = JSON.stringify({ entries: [{ key: "member:fern", value: null, deleted: true }] })
  const response = await fetch(origin + path, get({ method: "PUT", body }))
  assert.equal(response.status, 200)
  await response.text()
  for (const suffix of [
    path + "/",
    path + "?extra=yes",
    path + "#",
    "/v1/sync/workspace-sections",
    "/v1/sync/%62ot-sections",
    "/v1/sync/app/../bot-sections"
  ])
    await assertPutRejected(origin + suffix)
  assert.deepEqual(requests, [["PUT", path, body]])
})

test("the packaged WebSocket only accepts exact numeric loopback terminal URLs", () => {
  const origin = "ws://127.0.0.1:14201"
  const socket = "/v1/terminals/pty_1-A/socket?protocol=2&lastOutputSeq=0"
  const endpoint = origin + socket
  assert.equal(terminalEndpoint(endpoint), endpoint)
  const resumed = endpoint.slice(0, -1) + "3952"
  assert.equal(terminalEndpoint(resumed), resumed)
  for (const other of [
    "wss://127.0.0.1:14201",
    "ws://localhost:14201",
    "ws://127.0.0.1:0",
    "ws://127.0.0.1:65536",
    "ws://127.0.0.1:0123",
    "ws://127.0.0.2:14201",
    "ws://admin@127.0.0.1:14201",
    "ws://127.0.0.1:14201/x/.."
  ])
    assert.throws(() => terminalEndpoint(other + socket))
  for (const other of [
    socket.replace("pty_1-A", ".."),
    socket.replace("pty_1-A", "%2F"),
    socket.replace("pty_1-A", "a".repeat(129)),
    socket.replace("protocol=2", "protocol=1"),
    socket + "9",
    socket + "\n",
    socket + "#test",
    socket + "&extra=true",
    socket.slice(0, -1) + "9007199254740992"
  ])
    assert.throws(() => terminalEndpoint(origin + other))
})

function merge(...entries) {
  return JSON.stringify({ entries })
}

test("sidebar sync accepts only explicit merges in the matching namespace", async (t) => {
  const requests = []
  const origin = await local(t, async (req, res) => {
    requests.push([req.method, req.url, await text(req)])
    res.writeHead(200).end("{}")
  })
  const sections = "/v1/sync/workspace-sections"
  const preferences = "/v1/sync/client-preferences"
  const timestamp = { deviceId: "test", counter: 0, wallMs: 2 }
  const id = "23e8d08b-331e-4234-8881-eceba6a61726"
  const group = {
    key: "section:" + id,
    timestamp,
    value: { name: "Reading", position: "7000000000002" }
  }
  const pin = { key: "sidebar.pinnedWorkspaces", timestamp, value: [id] }
  async function submit(path, body) {
    return fetch(origin + path, get({ method: "PUT", body }))
  }
  for (const [path, body] of [
    [sections, merge(group)],
    [preferences, merge(pin)]
  ]) {
    const response = await submit(path, body)
    assert.equal(await response.text(), "{}")
    for (const other of [
      path + "/",
      path + "?",
      path + "#",
      path.replace("sync/", "sync/drop/../")
    ])
      await assert.rejects(submit(other, body), /Unsupported local request/)
  }
  for (const [path, body] of [
    [sections, merge(pin)],
    [preferences, merge(group)],
    [sections, merge(group, pin)],
    [sections, merge({ ...group, key: "section:broken" })],
    [sections, merge(group, group)],
    [preferences, merge({ ...pin, key: "sidebar.grouping" })],
    [preferences, merge()],
    [preferences, "{"],
    [sections, JSON.stringify({ entries: [group], clear: true })]
  ])
    await assert.rejects(submit(path, body), /Unsupported local request/)
  assert.deepEqual(requests, [
    ["PUT", sections, merge(group)],
    ["PUT", preferences, merge(pin)]
  ])
})
