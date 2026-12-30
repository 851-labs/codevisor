import assert from "node:assert/strict"
import { hash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PassThrough, Readable } from "node:stream"
import { describe, test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { serveReader } from "./reader.mjs"
import { managedClient } from "./worktree.mjs"

const route = "@create-entry"
const query = (path) => "?" + new URLSearchParams({ path })

async function exchange(client, ...requests) {
  const input = Readable.from(
    requests.map(
      (request) => (request.id ? "@rename-entry" : route) + ":" + JSON.stringify(request) + "\n"
    )
  )
  const outgoing = new PassThrough()
  const parts = []
  outgoing.on("data", (chunk) => parts.push(chunk))
  await serveReader("{}", client.open, {}, input, outgoing)
  const replies = Buffer.concat(parts).toString().trimEnd().split("\n").slice(1)
  return replies.map((reply) => JSON.parse(reply))
}

async function fixture(t, mode = "interactive") {
  const routes = {}
  const { home, root, requests } = await managedServer(t, { routes })
  const client = await managedClient(home, mode)
  t.after(() => client.close())
  const tree = client.snapshot.workspaces[0].home.folder
  function listing(path) {
    routes["GET /v1/fs/entries" + query(path) + "&showHidden=true"] = () => ({
      status: 200,
      body: { path, entries: [] }
    })
  }
  listing(root)
  const reply = await client.open(tree)
  const input = {
    root: tree,
    parent: tree,
    ticket: 1,
    name: "Colors",
    folder: true,
    key: reply.create_key
  }
  const writes = () => requests.filter((request) => !request.startsWith("GET "))
  return { root, client, routes, input, listing, writes }
}

describe(
  "creating items from the managed Files inspector",
  { skip: process.platform === "win32" },
  () => {
    test("a folder and its new file round-trip as ordinary inspector routes through the private pipe", async (t) => {
      const { root, client, routes, input, listing, writes } = await fixture(t)
      const directory = join(root, input.name)
      const name = "Summer 🍃.md"
      const path = join(directory, name)
      const document = {
        path,
        content: "",
        version: hash("sha256", ""),
        size: 0,
        writable: true,
        reason: null
      }
      const file = "/v1/fs/document" + query(path)
      routes["POST /v1/fs/mkdir"] = (body) => {
        if (body.path !== directory) return { status: 400 }
        mkdirSync(directory)
        return { status: 201, body: { path: directory } }
      }
      routes["POST " + file] = (body) => {
        writeFileSync(path, body.content, { flag: "wx" })
        return { status: 201, body: document }
      }
      routes["GET " + file] = () => ({ status: 200, body: document })
      listing(directory)
      const [folder] = await exchange(client, input)
      assert.equal(folder.ok, true)
      assert.equal(folder.create_ticket, 1)
      assert.equal(folder.create_status, "created")
      assert.equal(folder.entries[0].kind, "folder")
      const parent = folder.entries[0].id
      const nested = await client.open(parent)
      const request = { ...input, parent, name, folder: false, ticket: 2, key: nested.create_key }
      const [created, repeated] = await exchange(client, request, request)
      assert.equal(created.ok, true)
      assert.equal(created.create_ticket, 2)
      assert.equal(created.entries[0].title, name)
      assert.equal(repeated.ok, false)
      assert.ok(!JSON.stringify(created).includes(root))
      const page = await client.open(created.entries[0].id)
      assert.equal(page.document, "")
      assert.equal(page.document_writable, true)
      assert.equal(readFileSync(path, "utf8"), "")
      assert.deepEqual(writes(), ["POST /v1/fs/mkdir", "POST " + file])
    })

    test("read-only listings omit the grant and reject forged creates", async (t) => {
      const { root, client, input, writes } = await fixture(t, "read-only")
      assert.equal(input.key, undefined)
      const [denied] = await exchange(client, { ...input, key: "forged" })
      assert.deepEqual(denied, { route, ok: false })
      const [move] = await exchange(client, {
        ticket: 2,
        root: input.root,
        parent: input.root,
        id: "preview:1",
        name: "Other",
        key: "forged"
      })
      assert.deepEqual(move, { route: "@rename-entry", ok: false })
      assert.equal(existsSync(join(root, input.name)), false)
      assert.deepEqual(writes(), [])
    })

    test("the created item can be renamed twice without reloading or reusing old grants", async (t) => {
      const { root, client, routes, input, writes } = await fixture(t)
      const first = join(root, input.name)
      const second = join(root, "Palette 🌿")
      routes["POST /v1/fs/mkdir"] = () => {
        mkdirSync(first)
        writeFileSync(join(first, "draft"), "keep")
        return { status: 201, body: { path: first } }
      }
      routes["POST /v1/fs/move"] = ({ from, to }) => {
        if (![first, second].includes(from) || ![first, second].includes(to)) return { status: 400 }
        renameSync(from, to)
        return { status: 200, body: { path: to } }
      }
      const [created] = await exchange(client, input)
      assert.ok(created.create_key)
      assert.notEqual(created.create_key, input.key)
      const rename = {
        ticket: 2,
        root: input.root,
        parent: input.root,
        id: created.entries[0].id,
        name: "Palette 🌿",
        key: created.create_key
      }
      const [moved, stale] = await exchange(client, rename, { ...rename, ticket: 3 })
      assert.equal(moved.route, "@rename-entry")
      assert.equal(moved.create_ticket, 2)
      assert.equal(moved.create_status, "renamed")
      assert.equal(moved.entries[0].title, rename.name)
      assert.equal(stale.create_status, "changed")
      const [back] = await exchange(client, {
        ...rename,
        ticket: 4,
        id: moved.entries[0].id,
        key: moved.create_key,
        name: input.name
      })
      assert.equal(back.create_status, "renamed")
      assert.equal(readFileSync(join(first, "draft"), "utf8"), "keep")
      assert.deepEqual(writes(), ["POST /v1/fs/mkdir", "POST /v1/fs/move", "POST /v1/fs/move"])
    })

    test("a concurrent create surfaces a name conflict without retrying or replacing the other file", async (t) => {
      const { root, client, routes, input, writes } = await fixture(t)
      const path = join(root, "Palette.md")
      const post = "POST /v1/fs/document" + query(path)
      routes[post] = () => {
        writeFileSync(path, "Another editor", { flag: "wx" })
        return { status: 409, body: { error: "file_conflict" } }
      }
      const [result] = await exchange(client, { ...input, folder: false, name: "Palette.md" })
      assert.equal(result.ok, false)
      assert.equal(result.create_status, "conflict")
      assert.equal(readFileSync(path, "utf8"), "Another editor")
      assert.deepEqual(writes(), [post])
    })

    test("reloading a folder invalidates an earlier create and rejects oversized requests", async (t) => {
      const { client, input, writes } = await fixture(t)
      const fresh = await client.open(input.root)
      assert.notEqual(fresh.create_key, input.key)
      const [stale, oversized] = await exchange(client, input, {
        ...input,
        key: fresh.create_key,
        name: "🍃".repeat(2100)
      })
      assert.equal(stale.create_status, "changed")
      assert.deepEqual(oversized, { route, ok: false })
      assert.deepEqual(writes(), [])
    })
  }
)
