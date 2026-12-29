import assert from "node:assert/strict"
import { hash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"

import { serveReader } from "./reader.mjs"
import { documentServer } from "./save-document-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }
const send = (input) => "@save-document:" + JSON.stringify(input) + "\n"
const revision = (text) => hash("sha256", text)

async function start(t, options = {}, mode = "interactive") {
  const server = await documentServer(t, options)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const page = await client.open(server.tab)
  const request = {
    route: page.route,
    key: page.document_id,
    version: page.document_version,
    ticket: "save-1",
    text: "Edited\n"
  }
  return { ...server, client, page, request }
}

test(
  "successive explicit saves advance the version and never expose the checkout",
  posix,
  async (t) => {
    const { path, client, request, page, puts } = await start(t)
    assert.equal(page.document_save, true)
    const result = await client.saveDocument(request)
    assert.equal(result.route, "@save-document")
    assert.equal(result.ok, true)
    assert.equal(result.ticket, request.ticket)
    assert.equal(result.key, request.key)
    assert.equal(result.document_version, revision(request.text))
    assert.equal(JSON.stringify(result).includes(path), false)
    assert.equal(readFileSync(path, "utf8"), request.text)
    const next = { ...request, text: "\n", version: result.document_version, ticket: "save-2" }
    assert.equal((await client.saveDocument(next)).ok, true)
    assert.deepEqual(
      puts,
      [request, next].map(({ text, version }) => ({ path, content: text, version }))
    )
  }
)

test(
  "every save is guarded by the last observed revision and one active request per document",
  posix,
  async (t) => {
    const { client, request, page, puts } = await start(t)
    assert.equal((await client.saveDocument({ ...request, text: page.document })).ok, false)
    assert.equal(puts.length, 0)
    const pending = client.saveDocument(request)
    const second = await client.saveDocument({ ...request, ticket: "other", text: "second" })
    assert.equal(second.ok, false)
    assert.equal((await pending).ok, true)
    assert.equal((await client.saveDocument(request)).ok, false)
    assert.equal(puts.length, 1)
  }
)

test(
  "no write request can name a file or substitute a route without an open document",
  posix,
  async (t) => {
    const { client, request, puts, path } = await start(t)
    for (const patch of [
      { path },
      { route: path },
      { route: "preview:42" },
      { key: "document:0" },
      { version: "a".repeat(64) },
      { text: "\r" },
      { ticket: "bad ticket" }
    ]) {
      const result = await client.saveDocument({ ...request, ...patch })
      assert.equal(result.ok, false)
    }
    assert.deepEqual(puts, [])
  }
)

test(
  "read only connections keep the copy editor and receive no workspace save endpoint",
  posix,
  async (t) => {
    const { client, page, puts } = await start(t, {}, "read-only")
    assert.equal(page.document_writable, true)
    assert.equal(page.document_save, undefined)
    assert.equal(client.saveDocument, undefined)
    assert.deepEqual(puts, [])
  }
)

test(
  "an editor gets the latest text for review with no second write on conflict",
  posix,
  async (t) => {
    let competing = true
    const { client, request, path, puts } = await start(t, {
      beforePut({ path: file }) {
        if (competing) writeFileSync(file, "Update from Swift\n")
        competing = false
      }
    })
    const conflict = await client.saveDocument(request)
    assert.equal(conflict.ok, false)
    assert.equal(conflict.ticket, request.ticket)
    assert.equal(conflict.key, request.key)
    assert.equal(conflict.reason, "conflict")
    assert.equal(conflict.document, "Update from Swift\n")
    assert.equal(conflict.document_version, revision(conflict.document))
    assert.equal(readFileSync(path, "utf8"), conflict.document)
    assert.equal(puts.length, 1)
    assert.equal((await client.saveDocument(request)).ok, false)
    assert.equal(puts.length, 1)
    const approved = await client.saveDocument({
      ...request,
      ticket: "save-2",
      version: conflict.document_version
    })
    assert.equal(approved.ok, true)
    assert.equal(puts.length, 2)
  }
)

test("the private pipe only forwards exact save requests and matching receipts", async (t) => {
  const request = {
    route: "file:pane",
    key: "document:1",
    ticket: "save-1",
    version: revision("A"),
    text: "B"
  }
  const receipt = {
    route: "@save-document",
    ok: true,
    key: request.key,
    ticket: request.ticket,
    document_version: revision("B"),
    document_writable: true,
    document_save: true
  }
  const commands = [
    send({ ...request, path: "private" }),
    send(request),
    send(request),
    send(request)
  ]
  const incoming = Readable.from(commands)
  const outgoing = new PassThrough()
  t.after(() => {
    incoming.destroy()
    outgoing.destroy()
  })
  const output = []
  outgoing.on("data", (chunk) => output.push(chunk))
  const calls = []
  await serveReader(
    "{}",
    assert.fail,
    {
      saveDocument(input) {
        calls.push(input)
        if (calls.length === 1) return { ...receipt, ticket: "another" }
        if (calls.length === 2) return { ...receipt, key: "document:2" }
        return { ...receipt, path: "hidden" }
      }
    },
    incoming,
    outgoing
  )
  assert.deepEqual(calls, [request, request, request])
  const rows = Buffer.concat(output)
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  assert.deepEqual(
    rows.slice(1, 4).map((row) => row.ok),
    [false, false, false]
  )
  assert.deepEqual(rows.at(-1), receipt)
})

test(
  "a Markdown save projects only the new verified document links through the pipe",
  posix,
  async (t) => {
    const { client, request, page, path } = await start(t, {
      markdown: true,
      content: "[Old](preview.txt)"
    })
    assert.equal(page.links[0].href, "preview.txt")
    request.text = "[Check](Docs/check.txt#L2) and [unsafe](../other)"
    const data = []
    const outgoing = new PassThrough()
    outgoing.on("data", (b) => data.push(b))
    await serveReader(
      "{}",
      assert.fail,
      { saveDocument: client.saveDocument },
      Readable.from(["@save-document:" + JSON.stringify(request) + "\n"]),
      outgoing
    )
    const lines = Buffer.concat(data).toString().trim().split("\n")
    const ack = JSON.parse(lines.at(-1))
    assert.equal(ack.ok, true)
    assert.equal(ack.links.length, 1)
    assert.equal(ack.links[0].line, 2)
    assert.equal(ack.links[0].href, "Docs/check.txt#L2")
    assert.equal(JSON.stringify(ack.links).includes(path), false)
    const preview = await client.open(ack.links[0].tab.id)
    assert.equal(preview.document, "Nested file\n")
  }
)
