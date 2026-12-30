import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const file = "Colors 🍋.bin"
const folder = "Import sample"
const content = Buffer.from([0, 1, 2, 254, 255])
const put = (root) =>
  "PUT /v1/fs/file?" + new URLSearchParams({ path: join(root, folder, file), conflict: "keepBoth" })

export function importWrites(root) {
  return ["POST /v1/fs/mkdir", put(root)]
}

export async function exerciseImport(request, navigation, { root, home, routes }) {
  const source = join(home, folder)
  const directory = join(root, folder)
  const target = join(directory, file)
  const tree = navigation.workspaces[0].home.folder
  const listing = await request(tree)
  assert.equal(listing.ok, true)
  const input = {
    ticket: 47,
    root: tree,
    parent: tree,
    key: listing.create_key ?? "unavailable",
    paths: [source]
  }
  if (navigation.connection === "read-only") {
    assert.ok(!navigation.can_import)
    assert.equal(listing.create_key, undefined)
    assert.deepEqual(await request("@import-entries", input), {
      route: "@import-entries",
      ok: false
    })
    return
  }
  assert.equal(navigation.can_import, true)
  assert.ok(listing.create_key)
  mkdirSync(source)
  writeFileSync(join(source, file), content, { flag: "wx" })
  routes["POST /v1/fs/mkdir"] = (body) => {
    assert.deepEqual(body, { path: directory, conflict: "keepBoth" })
    mkdirSync(directory)
    return { status: 201, body: { path: directory } }
  }
  routes[put(root)] = (data) => {
    assert.deepEqual(data, content)
    writeFileSync(target, data, { flag: "wx" })
    return { status: 201, body: { path: target } }
  }
  routes["GET /v1/fs/file?" + new URLSearchParams({ path: target })] = () => ({
    status: 200,
    bytes: readFileSync(target)
  })
  let reply = await request("@import-entries", input)
  assert.equal(reply.waiting, true)
  while (reply.waiting) {
    assert.equal(reply.ok, true)
    assert.equal(reply.create_ticket, input.ticket)
    reply = await request("@import-progress:" + input.ticket)
  }
  assert.equal(reply.create_status, "imported")
  assert.equal(reply.import_count, 2)
  assert.deepEqual(readFileSync(target), content)
  assert.deepEqual(readFileSync(join(source, file)), content)
}
