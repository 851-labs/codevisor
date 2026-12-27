import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { chat, createdAt, sessionId } from "./delivery-fixture.mjs"
import { submission } from "./reader.mjs"
import { selection } from "./staging.mjs"
import { worktree } from "./worktree.mjs"

async function localServer(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blood-attachment-")))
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
    ["/v1/navigation", navigation],
    ["/v1/capabilities", { harnesses: [] }],
    ["/v1/sync/workspace-sections", {}],
    ["/v1/sandbox-profiles", {}],
    [session, detail],
    [session + "/queue", []]
  ])
  const files = []
  const prompts = []
  const unexpected = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost")
    const respond = (code, value) => {
      res.writeHead(code, { "Content-Type": "application/json" })
      res.end(JSON.stringify(value))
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
      if (req.method === "POST" && url.pathname === "/v1/files") {
        const name = url.searchParams.get("name")
        const record = {
          id: randomUUID(),
          kind: "file",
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
  return { root, files, prompts, detail }
}

async function attach(client, path) {
  const chosen = await selection("@stage:" + JSON.stringify({ path, release: "" }), client.files)
  assert.equal(chosen.ok, true)
  return chosen.asset.id
}

test("the worktree bridge sends the selected versions exactly once and recognizes the file-only echo", async (t) => {
  const { root, files, prompts, detail } = await localServer(t)
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  const page = await client.open(sessionId)
  assert.ok(page.ticket)
  const data = Buffer.alloc(283000, 55)
  const path = join(root, "change & test 🌱.txt")
  await writeFile(path, data)
  const first = await attach(client, path)
  await writeFile(path, "")
  const second = await attach(client, path)
  await writeFile(path, "changed")
  assert.deepEqual(files, [])
  const line =
    "@send:" +
    JSON.stringify({
      ticket: page.ticket,
      session: sessionId,
      text: "",
      files: [first, second],
      retry: false
    })
  assert.equal((await submission(line, client.submit)).delivery, "accepted")
  await submission(line, client.submit)
  assert.equal(prompts.length, 1)
  assert.equal(files.length, 2)
  assert.deepEqual(
    files.map((f) => f.length),
    [String(data.length), "0"]
  )
  assert.equal(files[0].data.equals(data), true)
  assert.equal(files[1].data.length, 0)
  const [prompt] = prompts
  assert.equal(prompt.text, "")
  assert.equal(prompt.messageId, page.ticket)
  assert.deepEqual(
    prompt.attachments.map((a) => a.fileId),
    files.map((f) => f.record.id)
  )
  assert.equal(JSON.stringify(prompt).includes(root), false)
  detail.items.push({
    ...detail.items[0],
    id: randomUUID(),
    sequence: 3,
    messageId: prompt.messageId,
    text: "",
    attachments: prompt.attachments
  })
  detail.eventCursor++
  const echo = await client.open(sessionId)
  assert.equal(echo.confirmed, page.ticket)
  assert.deepEqual(
    echo.lines.at(-1).files.map((f) => f.name),
    ["change & test 🌱.txt", "change & test 🌱.txt"]
  )
})

test("read-only selection stays local and machine replacement after uploading blocks the prompt", async (t) => {
  const { root, files, prompts } = await localServer(t)
  const path = join(root, "replace.txt")
  await writeFile(path, "sample")
  const read = await worktree(root)
  t.after(() => read.close())
  const selected = await attach(read, path)
  await assert.rejects(read.files.upload([selected]))
  assert.equal(files.length, 0)
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  const { ticket } = await client.open(sessionId)
  const id = await attach(client, path)
  const line =
    "@send:" + JSON.stringify({ ticket, session: sessionId, text: "", files: [id], retry: false })
  assert.equal((await submission(line, client.submit)).delivery, "blocked")
  assert.equal(files.length, 1)
  assert.deepEqual(prompts, [])
})
