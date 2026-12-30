import assert from "node:assert/strict"
import { existsSync, mkdirSync, renameSync } from "node:fs"
import { join } from "node:path"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"

import { serveReader } from "./reader.mjs"
import { entries, fixture, target } from "./trash-fixture.mjs"
import { treeActions } from "./tree-actions.mjs"

const route = "@trash-entries"

function client(t, options = {}) {
  const base = fixture(t, options)
  const { tree, inspector, root, routes } = base
  const writes = []
  function write(method, url, body) {
    writes.push({ method, url })
    if (method !== "POST") return undefined
    if (url === "fs/mkdir" && body.path === join(root, "Guide")) {
      mkdirSync(body.path)
      return { path: body.path }
    }
    if (url === "fs/move" && body.from === base.draft && body.to === join(root, "final.md")) {
      renameSync(body.from, body.to)
      return { path: body.to }
    }
    return undefined
  }
  if (options.remote) base.info.kind = "remote"
  const edits = treeActions(
    base,
    base.get,
    options.readOnly ? undefined : write,
    base.verifyTab,
    options.noTrash ? null : base.recycle
  )
  inspector.request(tree, routes)
  const listing = edits.reply(tree, { path: root, entries: entries(root) })
  const key = listing.create_key
  const id = target(listing, "draft.txt").id
  const payload = { root: tree, ticket: 1, targets: [{ id, parent: tree, key }] }
  const line = (body = payload) => route + ":" + JSON.stringify(body)
  return { ...base, ...edits, writes, listing, payload, line }
}

async function pipe(open, lines, offline = false) {
  const incoming = Readable.from(lines.map((line) => line + "\n"))
  const outgoing = new PassThrough()
  const results = []
  outgoing.on("data", (chunk) => results.push(chunk))
  await serveReader("{}", open, { offline }, incoming, outgoing)
  return Buffer.concat(results)
    .toString()
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((part) => JSON.parse(part))
}

test("a confirmed trash selection is dispatched exactly once and returns only removed routes", async (t) => {
  const f = client(t)
  assert.equal(f.canTrash, true)
  f.payload.targets.push(target(f.listing, "docs"))
  const [reply, repeated] = await pipe(f.edit, [f.line(), f.line()])
  assert.deepEqual(reply, {
    route,
    ok: true,
    create_ticket: 1,
    create_status: "trashed",
    trashed_routes: [f.file.id]
  })
  assert.equal(repeated.ok, false)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].length, 2)
  assert.deepEqual(f.writes, [])
  assert.equal(existsSync(f.docs), false)
  assert.equal(existsSync(f.draft), false)
})

test("an offline reader never dispatches a trash route", async (t) => {
  const f = client(t)
  let reads = 0
  await pipe(
    (id) => {
      reads++
      return f.edit(id)
    },
    [f.line()],
    true
  )
  assert.equal(reads, 0)
  assert.deepEqual(f.calls, [])
  assert.equal(existsSync(f.draft), true)
})

test("read-only, remote and unavailable trash clients refuse forged selections", async (t) => {
  for (const options of [{ readOnly: true }, { remote: true }, { noTrash: true }]) {
    const f = client(t, options)
    assert.equal(f.canTrash, false)
    assert.deepEqual(await f.edit(f.line(f.input)), { route, ok: false })
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.calls, [])
    assert.equal(existsSync(f.draft), true)
  }
})

test("reader routing rejects invalid, oversized and unsolicited trash replies", async (t) => {
  const f = client(t)
  const bad = { route, ok: false }
  assert.deepEqual(await pipe(f.edit, [route + ":{", f.line() + " ".repeat(65536)]), [bad, bad])
  assert.deepEqual(await pipe(() => ({ route: "@create-entry", ok: true }), [f.line()]), [bad])
  assert.deepEqual(f.calls, [])
  assert.equal(existsSync(f.draft), true)
})

test("only the renewed listing key covers the newly created or renamed item", async (t) => {
  for (const folder of [true, false]) {
    const f = client(t)
    const request = { root: f.tree, parent: f.tree, key: f.listing.create_key, ticket: 1 }
    const edit = folder
      ? { ...request, name: "Guide", folder }
      : { ...request, name: "final.md", id: f.file.id }
    const name = folder ? "@create-entry" : "@rename-entry"
    const [receipt] = await pipe(f.edit, [name + ":" + JSON.stringify(edit)])
    assert.equal(receipt.ok, true)
    const id = receipt.entries[0].id
    assert.ok(receipt.create_key && receipt.create_key !== request.key)
    const removal = (key) =>
      f.line({ root: f.tree, ticket: 2, targets: [{ parent: f.tree, id, key }] })
    const [stale, ok] = await pipe(f.edit, [removal(request.key), removal(receipt.create_key)])
    assert.equal(stale.create_status, "changed")
    assert.equal(ok.create_status, "trashed")
    assert.equal(f.calls.length, 1)
    assert.deepEqual(f.writes, [{ method: "POST", url: folder ? "fs/mkdir" : "fs/move" }])
    assert.equal(existsSync(join(f.root, edit.name)), false)
  }
})

test("concurrent tree edits cannot race a pending move to Trash", async (t) => {
  const started = Promise.withResolvers()
  const hold = Promise.withResolvers()
  const f = client(t, {
    async recycle(items, move) {
      started.resolve()
      await hold.promise
      return move(items)
    }
  })
  const pending = f.edit(f.line())
  try {
    await started.promise
    const rename = { root: f.tree, ticket: 2, name: "final.md", ...f.payload.targets[0] }
    const reply = await f.edit("@rename-entry:" + JSON.stringify(rename))
    assert.deepEqual(reply, { route: "@rename-entry", ok: false })
    assert.deepEqual(f.writes, [])
    assert.equal(existsSync(f.draft), true)
  } finally {
    hold.resolve()
  }
  assert.equal((await pending).ok, true)
  assert.equal(f.calls.length, 1)
})
