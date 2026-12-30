import assert from "node:assert/strict"
import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { pipe, mutations } from "./settings-transport-fixture.mjs"
import { entries } from "./trash-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const query = (path) => "GET /v1/fs/entries?" + new URLSearchParams({ path, showHidden: "true" })
const route = (root, ...ids) => "@copy-files:" + JSON.stringify({ root, ids })
const id = (listing, name) => listing.entries.find((row) => row.title === name).id

async function fixture(t, mode) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { root, home } = server
  const folder = join(root, ".config")
  const note = join(folder, "note.md")
  const icon = join(root, "mark.bin")
  mkdirSync(folder)
  writeFileSync(note, "draft")
  writeFileSync(icon, Buffer.from([255, 1]))
  mkdirSync(join(root, ".git"))
  for (const path of [root, folder])
    routes[query(path)] = () => ({ status: 200, body: { path, entries: entries(path) } })
  const client = await managedClient(home, mode)
  t.after(() => client.close())
  const tree = client.snapshot.workspaces[0].home.folder
  const send = await pipe(t, client.open)
  const listing = await send(tree)
  const config = id(listing, ".config")
  const file = id(await send(config), "note.md")
  const binary = id(listing, "mark.bin")
  return { server, folder, note, icon, tree, send, listing, config, file, binary }
}

for (const mode of ["interactive", "read-only"]) {
  test(
    mode + " can request Finder paths in selection order without reading file contents or writing",
    async (t) => {
      const { server, folder, note, icon, tree, send, listing, config, file, binary } =
        await fixture(t, mode)
      assert.ok(!listing.entries.some((row) => row.title === ".git"))
      const count = server.requests.length
      const request = route(tree, binary, file, config)
      const reply = await send(request)
      assert.deepEqual(reply, { route: request, ok: true, copy_paths: [icon, note, folder] })
      assert.equal(
        server.requests.slice(count).filter((path) => path === "GET /v1/navigation").length,
        1
      )
      assert.deepEqual(
        server.requests.filter((path) => path.startsWith("GET /v1/fs/file")),
        []
      )
      assert.deepEqual(mutations(server), [])
    }
  )

  test(
    mode + " refuses paths and obsolete file tokens even when the replacement has identical bytes",
    async (t) => {
      const { server, note, tree, send, file, binary } = await fixture(t, mode)
      renameSync(note, note + ".previous")
      writeFileSync(note, "draft")
      for (const request of [
        route(tree, note),
        route(tree, binary, file),
        route(tree, file),
        route(tree, binary, binary)
      ]) {
        assert.deepEqual(await send(request), { route: request, ok: false })
      }
      assert.deepEqual(mutations(server), [])
    }
  )
}

test("copying the same row after ownership changes fails without returning paths", async (t) => {
  const { server, tree, send, binary } = await fixture(t, "interactive")
  const request = route(tree, binary)
  assert.ok((await send(request)).ok)
  server.pages.get("/v1/navigation").workspaces[0].isArchived = true
  assert.deepEqual(await send(request), { route: request, ok: false })
  assert.deepEqual(mutations(server), [])
})
