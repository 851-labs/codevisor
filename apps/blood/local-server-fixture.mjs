import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { chat, createdAt, sessionId } from "./delivery-fixture.mjs"

export async function localServer(t, { rename, routes = {}, uploadKind } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blood-local-")))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { navigation, detail } = chat(root)
  const bootId = randomUUID()
  const info = { id: "local", kind: "local", version: "dev", machineId: "test", name: "Mac" }
  const health = {
    ok: true,
    version: info.version,
    processId: process.pid,
    bootId,
    database: "ready"
  }
  const session = "/v1/sessions/" + sessionId
  const pages = new Map([
    ["/v1/health", health],
    ["/v1/info", info],
    [
      "/v1/machines",
      { machines: [{ id: info.id, name: info.name, online: true, isCurrent: true }] }
    ],
    ["/v1/navigation", navigation],
    ["/v1/capabilities", { harnesses: [] }],
    ["/v1/sync/workspace-sections", {}],
    ["/v1/sync/client-preferences", { namespace: "client-preferences", entries: [] }],
    ["/v1/sandbox-profiles", {}],
    [session, detail],
    [session + "/queue", []]
  ])
  if (!routes["GET /v1/feature-flags"]) pages.set("/v1/feature-flags", { flags: [] })
  const files = []
  const prompts = []
  const unexpected = []
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.method + " " + req.url)
    const url = new URL(req.url, "http://localhost")
    const respond = (code, value) => {
      res.writeHead(code, { "Content-Type": "application/json" })
      res.end(JSON.stringify(value))
    }
    function serveRoute(handler, data) {
      try {
        const upload = req.method === "PUT" && url.pathname === "/v1/fs/file"
        let body
        if (upload) body = data
        else if (data.length) body = JSON.parse(data)
        const reply = handler(body, { navigation, detail, info })
        if (reply.disconnect) res.destroy()
        else if (Buffer.isBuffer(reply.bytes)) {
          res.writeHead(reply.status, reply.headers)
          res.end(reply.bytes)
        } else if (reply.events !== undefined) {
          res.writeHead(reply.status, { "Content-Type": "text/event-stream" })
          res.end(reply.events)
        } else respond(reply.status, reply.body)
      } catch (error) {
        unexpected.push(error)
        respond(500, {})
      }
    }

    if (req.method === "GET" && pages.has(url.pathname)) {
      respond(200, pages.get(url.pathname))
      return
    }
    const chunks = []
    req.on("data", (chunk) => {
      chunks.push(chunk)
    })
    req.on("end", () => {
      const data = Buffer.concat(chunks)
      const handler = routes[req.method + " " + req.url]
      if (handler) serveRoute(handler, data)
      else if (
        rename &&
        req.method === "PATCH" &&
        url.pathname === "/v1/workspaces/workspace" &&
        !url.search
      ) {
        const changed = rename(JSON.parse(data), navigation.workspaces[0], info)
        respond(changed.status, changed.body)
      } else if (req.method === "POST" && url.pathname === "/v1/files") {
        const name = url.searchParams.get("name")
        const record = {
          id: randomUUID(),
          kind: uploadKind?.(name, req.headers["content-type"], data) ?? "file",
          name,
          createdAt,
          mimeType: req.headers["content-type"],
          sizeBytes: data.length,
          sha256: createHash("sha256").update(data).digest("hex")
        }
        files.push({ record, data, length: req.headers["content-length"] })
        if (name === "replace.txt") info.machineId = "replacement"
        respond(201, record)
      } else if (req.method === "POST" && url.pathname === session + "/prompt") {
        const body = JSON.parse(data)
        prompts.push(body)
        respond(202, { accepted: true, sessionId, queueItemId: body.messageId, delivered: "sent" })
      } else {
        unexpected.push([req.method, url.pathname])
        respond(404, {})
      }
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    assert.deepEqual(unexpected, [])
  })
  const folder = join(root, "tmp", ".codevisor", "data")
  await mkdir(folder, { recursive: true })
  const record = JSON.stringify({ port: server.address().port, pid: process.pid, bootId })
  for (const name of ["server-port.json", "server-startup.json"])
    await writeFile(join(folder, name), record)
  return { root, files, prompts, detail, pages, requests, listener: server }
}
