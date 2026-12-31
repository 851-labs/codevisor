import assert from "node:assert/strict"
import { test } from "node:test"

import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const route = "@settings-projects"

async function connected(t, { frame, settings } = {}) {
  const reads = []
  const routes = {
    "GET /v1/storage": () => ({ status: 404, body: {} }),
    "GET /v1/projects/clone-settings"(_, context) {
      reads.push("clone-settings")
      if (settings) return settings(context)
      return {
        status: 200,
        body: {
          baseFolder: "/projects/team",
          defaultBaseFolder: "/private/default",
          secret: "hidden"
        }
      }
    }
  }
  const f = await localServer(t, { routes })
  const navigation = f.pages.get("/v1/navigation")
  const server = await worktree(f.root, { frame })
  t.after(() => server.close())
  assert.deepEqual(reads, [])
  assert.equal(JSON.stringify(server.snapshot).includes(f.root), false)
  assert.deepEqual(f.files, [])
  assert.deepEqual(f.prompts, [])
  return { f, server, navigation, reads }
}

test("Projects reads machine-local folders only for the explicit Settings request", async (t) => {
  const { f, server, navigation, reads } = await connected(t)
  const project = { id: "project", repository: "", base_branch: "", locations: [f.root] }
  assert.deepEqual(await server.open(route), {
    ok: true,
    route,
    project_rows: [project],
    clone_folder: "/projects/team"
  })
  assert.deepEqual(reads, ["clone-settings"])
  assert.equal(JSON.stringify(server.snapshot).includes("/projects/team"), false)
  navigation.eventCursor++
  navigation.projects[0].locations[0].folderPath += "/moved"
  assert.deepEqual((await server.open(route)).project_rows, [])
  assert.deepEqual(f.prompts, [])
})

test("Settings keeps the verified project list when the clone location is unsupported or unsafe", async (t) => {
  let result
  const { server } = await connected(t, { settings: () => result })
  for (const reply of [
    { status: 404, body: {} },
    { status: 200, body: { baseFolder: "../missing" } },
    { status: 200, body: { baseFolder: "/x/token=private" } },
    { status: 200, body: { baseFolder: "/unsafe\nvalue" } }
  ]) {
    result = reply
    const page = await server.open(route)
    assert.equal(page.clone_folder, "")
    assert.deepEqual(
      page.project_rows.map((row) => row.id),
      ["project"]
    )
  }
})

test("Projects rejects stale navigation and a replaced local machine", async (t) => {
  const { server, navigation, f } = await connected(t)
  navigation.eventCursor--
  await assert.rejects(server.open(route))
  navigation.eventCursor++
  f.pages.get("/v1/info").machineId = "changed"
  await assert.rejects(server.open(route))
})

test("Frames cannot request installed locations or the machine clone folder", async (t) => {
  const { server, reads } = await connected(t, { frame: {} })
  await assert.rejects(server.open(route))
  assert.deepEqual(reads, [])
})
