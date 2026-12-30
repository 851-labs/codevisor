import assert from "node:assert/strict"
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { test } from "node:test"

import { documentServer, registerDocument } from "./save-document-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }

async function open(t) {
  const routes = {}
  const server = await documentServer(t, { routes, markdown: true })
  const { root, folder, puts } = server
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())

  function list(path) {
    routes["GET /v1/fs/entries?" + new URLSearchParams({ path, showHidden: true })] = () => ({
      status: 200,
      body: {
        path,
        entries: readdirSync(path, { withFileTypes: true }).map((entry) => ({
          name: entry.name,
          path: join(path, entry.name),
          isDirectory: entry.isDirectory(),
          isSymbolicLink: entry.isSymbolicLink()
        }))
      }
    })
  }

  list(root)
  list(join(root, "Docs"))
  function prepare(from, to) {
    routes["POST /v1/fs/move"] = (body) => {
      if (body.from !== from || body.to !== to) return { status: 400 }
      renameSync(from, to)
      return { status: 200, body: { path: to } }
    }
  }

  function move(listing, title, name) {
    const request = {
      ticket: 1,
      key: listing.create_key,
      root: folder,
      parent: listing.route,
      id: listing.entries.find((row) => row.title === title).id,
      name
    }
    return client.open("@rename-entry:" + JSON.stringify(request))
  }
  return { client, routes, server, root, folder, puts, prepare, move }
}

function save(client, page) {
  return client.saveDocument({
    route: page.route,
    key: page.document_id,
    version: page.document_version,
    ticket: "edit-after-rename",
    text: "new contents"
  })
}

test(
  "a moved preview retains its editor identity and requires a fresh read for Save",
  posix,
  async (t) => {
    const { client, routes, root, folder, server, puts, prepare, move } = await open(t)
    const from = server.previewPath
    const to = join(root, "plan.txt")
    prepare(from, to)
    registerDocument(routes, to, puts)
    const listing = await client.open(folder)
    const file = listing.entries.find((row) => row.title === basename(from))
    const before = await client.open(file.id)
    const receipt = await move(listing, file.title, basename(to))
    assert.equal(receipt.create_status, "renamed")
    assert.equal(receipt.entries[0].id, file.id)
    writeFileSync(from, "unrelated", { flag: "wx" })
    assert.equal((await save(client, before)).ok, false)
    assert.deepEqual(puts, [])
    const next = await client.open(file.id)
    assert.equal(next.document_id, before.document_id)
    assert.equal((await save(client, next)).ok, true)
    assert.deepEqual(
      puts.map((p) => p.path),
      [to]
    )
    assert.equal(readFileSync(from, "utf8"), "unrelated")
    const refreshed = await client.open(folder)
    const replacement = refreshed.entries.find((row) => row.title === file.title)
    assert.notEqual(replacement.id, file.id)
    assert.notEqual((await client.open(replacement.id)).document_id, before.document_id)
  }
)

test(
  "renaming a folder follows nested drafts and leaves prefix siblings untouched",
  posix,
  async (t) => {
    const { client, routes, root, folder, puts, prepare, move } = await open(t)
    const from = join(root, "Docs")
    const to = join(root, "Guides")
    const sibling = join(root, "Docs.txt")
    writeFileSync(sibling, "sibling", { flag: "wx" })
    registerDocument(routes, sibling, puts)
    prepare(from, to)
    const destination = join(to, "check.txt")
    registerDocument(routes, destination, puts)
    const listing = await client.open(folder)
    const other = await client.open(listing.entries.find((row) => row.title === "Docs.txt").id)
    const parent = listing.entries.find((row) => row.title === "Docs").id
    const child = await client.open(parent)
    const file = child.entries.find((row) => row.title === "check.txt")
    const before = await client.open(file.id)
    const result = await move(listing, "Docs", "Guides")
    assert.equal(result.create_status, "renamed")
    assert.equal(result.entries[0].id, parent)
    assert.deepEqual(result.rename_routes, [file.id])
    assert.equal((await save(client, before)).ok, false)
    mkdirSync(from)
    const oldGrant = await client.open(
      "@create-entry:" +
        JSON.stringify({
          ticket: 2,
          key: child.create_key,
          root: folder,
          parent,
          folder: true,
          name: "Example"
        })
    )
    assert.equal(oldGrant.ok, false)
    assert.ok(!result.entries[0].create_key)
    const next = await client.open(file.id)
    assert.equal(next.document_id, before.document_id)
    assert.equal((await save(client, next)).ok, true)
    assert.equal((await save(client, other)).ok, true)
    assert.deepEqual(
      puts.map((p) => p.path),
      [destination, sibling]
    )
  }
)
