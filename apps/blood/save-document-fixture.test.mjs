import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  linkSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { basename } from "node:path"
import { test } from "node:test"

import { fetch } from "./mac/loopback.mjs"
import { documentServer } from "./save-document-fixture.mjs"
import { read } from "./worktree-http.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const digest = (content) => createHash("sha256").update(content).digest("hex")

test("one workspace opens a file tab and a preview without saving", posixOnly, async (t) => {
  const content = "café\r\n"
  const server = await documentServer(t, { content, previewContent: "" })
  const { home, tab, folder, path, previewPath, puts } = server
  const client = await managedClient(home, "interactive")
  t.after(() => client.close())

  const [workspace] = client.snapshot.workspaces
  assert.equal(workspace.home.folder, folder)
  assert.equal(workspace.tabs.length, 1)
  assert.equal(workspace.tabs[0].id, tab)
  assert.match(tab, /^file:[a-f0-9-]+$/)
  assert.match(folder, /^tree:\d+$/)

  const { entries } = await client.open(folder)
  assert.equal(entries.length, 2)
  assert.equal(entries.find((entry) => entry.title === basename(path)).id, tab)
  const preview = entries.find((entry) => entry.title === basename(previewPath))
  assert.match(preview.id, /^preview:\d+$/)

  const file = await client.open(tab)
  const peer = await client.open(preview.id)
  assert.equal(file.document, "café\n")
  assert.equal(file.document_version, digest(content))
  assert.equal(file.document_writable, true)
  assert.equal(peer.document, "")
  assert.equal(peer.document_version, digest(""))
  assert.equal(peer.document_writable, true)
  assert.match(file.document_id, /^document:\d+$/)
  assert.match(peer.document_id, /^document:\d+$/)
  assert.notEqual(file.document_id, peer.document_id)
  assert.deepEqual(puts, [])
})

test("PUT updates only the addressed file and returns its new revision", posixOnly, async (t) => {
  const server = await connect(t, { content: "abc", previewContent: "abc" })
  const { get, put, path, previewPath, puts } = server
  const version = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  const content = "\uFEFF🍤\r\n"
  const expected = {
    path: previewPath,
    content,
    version: digest(content),
    size: 9,
    writable: true,
    reason: null
  }
  const saved = await put(previewPath, { path, content, version })
  assert.deepEqual(saved, { status: 200, body: expected })
  assert.deepEqual(await get(previewPath), expected)
  assert.deepEqual(readFileSync(previewPath), Buffer.from(content))
  assert.equal(readFileSync(path, "utf8"), "abc")

  const stale = await put(previewPath, { content: "stale", version })
  assert.equal(stale.status, 409)
  assert.deepEqual(stale.body, {
    code: "file_conflict",
    error: "This file changed on the machine. Review the changes before saving."
  })
  assert.equal(readFileSync(previewPath, "utf8"), content)

  const cleared = await put(path, { content: "", version })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.body.version, digest(""))
  assert.equal(readFileSync(path).length, 0)
  assert.deepEqual(puts, [
    { path: previewPath, content, version },
    { path: previewPath, content: "stale", version },
    { path, content: "", version }
  ])
})

test("a disk edit wins until the client supplies its version", posixOnly, async (t) => {
  const { get, put, path } = await connect(t, {
    content: "first",
    beforePut(request) {
      if (request.version === digest("first")) writeFileSync(request.path, "other")
    }
  })

  const original = await get(path)
  const stale = await put(path, { content: "mine", version: original.version })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, "file_conflict")
  assert.equal(readFileSync(path, "utf8"), "other")

  const current = await get(path)
  assert.equal(current.version, digest("other"))
  const saved = await put(path, { content: "mine", version: current.version })
  assert.equal(saved.status, 200)
  assert.equal(readFileSync(path, "utf8"), "mine")
})

test("invalid saves and blocked files keep their original bytes", posixOnly, async (t) => {
  const binary = Buffer.from([0xff, 0xfe])
  const { path, previewPath, get, put } = await connect(t, {
    content: "original",
    previewContent: binary
  })
  const { version } = await get(path)
  const malformed = [{ content: "" }, { content: null, version }, { content: "", version: 1 }]
  for (const body of malformed) {
    const invalid = await put(path, body)
    assert.equal(invalid.status, 400)
    assert.equal(invalid.body.code, "invalid_request")
  }
  const nul = await put(path, { content: "text\0", version })
  assert.equal(nul.status, 413)
  assert.equal(nul.body.code, "file_too_large")

  chmodSync(path, 0o400)
  for (const target of [path, previewPath]) {
    const current = await get(target)
    assert.equal(current.writable, false)
    assert.equal(current.content, target === path ? "original" : null)
    const refused = await put(target, { content: "changed", version: current.version })
    assert.equal(refused.status, 403)
    assert.equal(refused.body.code, "permission_denied")
  }
  assert.equal(readFileSync(path, "utf8"), "original")
  assert.deepEqual(readFileSync(previewPath), binary)
})

test("a missing file or a replacement link never redirects a save", posixOnly, async (t) => {
  const server = await connect(t, { content: "same", previewContent: "same" })
  const { get, put, path, previewPath } = server
  const { version } = await get(path)
  const edit = { content: "changed", version }
  unlinkSync(path)
  assert.equal((await put(path, edit)).status, 404)
  assert.equal(existsSync(path), false)

  for (const link of [symlinkSync, linkSync]) {
    link(previewPath, path)
    assert.equal((await put(path, edit)).status, 403)
    assert.equal(readFileSync(previewPath, "utf8"), "same")
    unlinkSync(path)
  }
})

const route = (path) => "fs/document?" + new URLSearchParams({ path })

async function connect(t, options) {
  const server = await documentServer(t, options)
  const { port } = server.record
  const get = (path) => read(port, route(path), undefined, t.signal)

  async function put(path, body) {
    const response = await fetch("http://127.0.0.1:" + port + "/v1/" + route(path), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: t.signal
    })
    return { status: response.status, body: await response.json() }
  }

  return { ...server, get, put }
}
