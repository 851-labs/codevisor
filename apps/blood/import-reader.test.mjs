import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { before, describe, test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { loadBridge } from "./dev-imaging.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { canImportFolders } from "./recycle.mjs"
import { mutations, pipe } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const start = "@import-entries"
const poll = "@import-progress"
const cancel = "@cancel-import"
const line = (input) => start + ":" + JSON.stringify(input)
const query = (path) => "?" + new URLSearchParams({ path })
const put = (path) => "PUT /v1/fs/file?" + new URLSearchParams({ path, conflict: "keepBoth" })

async function fixture(t, mode = "interactive") {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { home, root } = server
  const client = await managedClient(home, mode)
  t.after(() => client.close())
  const tree = client.snapshot.workspaces[0].home.folder
  routes["GET /v1/fs/entries" + query(root) + "&showHidden=true"] = () => ({
    status: 200,
    body: { path: root, entries: [] }
  })
  const key = (await client.open(tree)).create_key
  const send = await pipe(t, client.open)
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-fixture-source-")))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const input = { ticket: 1, root: tree, parent: tree, key, paths: [join(parent, "Demo 🌸")] }
  const writes = () => mutations(server)
  return { client, root, routes, input, send, writes, server }
}

async function finish(send, ticket = 1) {
  const deadline = AbortSignal.timeout(30000)
  let count = 0
  while (true) {
    await setImmediate(undefined, { signal: deadline })
    const reply = await send(poll + ":" + ticket)
    assert.equal(reply.route, poll)
    assert.equal(reply.create_ticket, ticket)
    assert.ok(reply.import_count >= count)
    count = reply.import_count
    if (!reply.waiting) return reply
    assert.equal(reply.ok, true)
  }
}

describe(
  "managed Finder imports",
  { skip: process.platform !== "darwin" || !canImportFolders },
  () => {
    before(async () => {
      await loadBridge()
    })

    test("a folder collision preserves the old folder, nested binary bytes, empty folders and the source", async (t) => {
      const { root, routes, input, send, writes, client } = await fixture(t)
      assert.equal(client.snapshot.can_import, true)
      const [source] = input.paths
      mkdirSync(source)
      mkdirSync(join(source, "Folder"))
      const name = "Bytes #.bin"
      const bytes = Buffer.from([0, 0xff, 0, 1, 0x88])
      writeFileSync(join(source, name), bytes)
      writeFileSync(join(source, ".DS_Store"), "ignore")
      const old = join(root, "Demo 🌸")
      const copy = old + " 2"
      const nested = join(copy, "Folder")
      const dest = join(copy, name)
      mkdirSync(old)
      writeFileSync(join(old, "original.txt"), "original")
      routes["POST /v1/fs/mkdir"] = (body) => {
        assert.equal(body.conflict, "keepBoth")
        assert.ok([old, nested].includes(body.path))
        const path = body.path === old ? copy : nested
        mkdirSync(path)
        return { status: 201, body: { path } }
      }
      routes[put(dest)] = (data) => {
        assert.deepEqual(data, bytes)
        writeFileSync(dest, data, { flag: "wx" })
        return { status: 201, body: { path: dest } }
      }
      routes["GET /v1/fs/file" + query(dest)] = () => ({ status: 200, bytes: readFileSync(dest) })
      assert.deepEqual(await send(line(input)), {
        route: start,
        ok: true,
        waiting: true,
        create_ticket: 1,
        import_count: 0
      })
      assert.deepEqual(await send(line(input)), { route: start, ok: false })
      assert.deepEqual(await send(cancel + ":2"), { route: cancel, ok: false })
      assert.deepEqual(await finish(send), {
        route: poll,
        ok: true,
        create_ticket: 1,
        import_count: 3,
        create_status: "imported"
      })
      assert.equal(readFileSync(join(old, "original.txt"), "utf8"), "original")
      assert.deepEqual(readFileSync(dest), bytes)
      assert.deepEqual(readFileSync(join(source, name)), bytes)
      assert.equal(existsSync(nested), true)
      assert.equal(existsSync(join(copy, ".DS_Store")), false)
      assert.deepEqual(await send(poll + ":1"), { route: poll, ok: false })
      assert.equal((await send(line({ ...input, ticket: 2 }))).waiting, true)
      assert.equal((await finish(send, 2)).create_status, "changed")
      assert.deepEqual(writes().toSorted(), ["POST /v1/fs/mkdir", "POST /v1/fs/mkdir", put(dest)])
    })

    test("blocked and read-only requests never reach the machine's write routes", async (t) => {
      const { client, input, send, writes } = await fixture(t, "read-only")
      assert.ok(!client.snapshot.can_import)
      assert.equal(input.key, undefined)
      assert.deepEqual(await send(line({ ...input, key: "forged" })), { route: start, ok: false })
      for (const route of [cancel, poll])
        assert.deepEqual(await send(route + ":1"), { route, ok: false })
      assert.deepEqual(writes(), [])
    })

    test("a rejected receipt leaves the verified copy count at the last confirmed item", async (t) => {
      const { root, input, send, writes, routes } = await fixture(t)
      const [source] = input.paths
      mkdirSync(source)
      writeFileSync(join(source, "alpha.txt"), "text")
      const actual = join(root, "Demo 🌸")
      const dest = join(actual, "alpha.txt")
      routes["POST /v1/fs/mkdir"] = () => {
        mkdirSync(actual)
        return { status: 201, body: { path: actual } }
      }
      routes[put(dest)] = (data) => {
        writeFileSync(dest, data, { flag: "wx" })
        return { disconnect: true }
      }
      await send(line(input))
      assert.deepEqual(await finish(send), {
        route: poll,
        ok: false,
        create_ticket: 1,
        import_count: 1,
        create_status: "unconfirmed"
      })
      assert.equal(readFileSync(dest, "utf8"), "text")
      assert.deepEqual(writes(), ["POST /v1/fs/mkdir", put(dest)])
    })

    test("loss of workspace identity before the drop is processed blocks dispatch", async (t) => {
      const { server, input, send, writes } = await fixture(t)
      writeFileSync(input.paths[0], "test")
      server.pages.get("/v1/navigation").workspaces.length = 0
      assert.equal((await send(line(input))).waiting, true)
      assert.equal((await finish(send)).create_status, "changed")
      assert.deepEqual(writes(), [])
    })
  }
)
