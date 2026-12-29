import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { sessionId } from "./delivery-fixture.mjs"
import { addSide } from "./launch-fixture.mjs"
import { workspaceBody } from "./launch-workspace.mjs"
import { managedConnection } from "./local-connection.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { publishArrivals } from "./sidebar-arrivals.mjs"
import { worktreeWriter } from "./worktree-http.mjs"
import { managedClient } from "./worktree.mjs"

const managed = { skip: process.platform === "win32", timeout: 60_000 }
const workspaceId = "1b403f5a-472f-4845-9a9a-7fc81fe67750"
const sessionPath = "/v1/sessions/" + sessionId

test("an empty sidebar discovers another client's project and chat once", managed, async (t) => {
  const server = await fixture(t)
  const reader = await browse(t, server)
  assert.deepEqual(reader.snapshot.projects, [])

  await server.createProject()
  await server.createWorkspace()
  await assert.rejects(reader.open(sessionId), /Unknown workspace tab/)
  await expectAddition(reader, {
    selected: "",
    projects: [{ id: "project", name: "Project", git: false, worktree: false, locations: 1 }],
    project_stars: [],
    can_star_projects: true
  })
  assert.deepEqual(await reader.poll({ unchanged: true }), [])

  server.navigation.sessions[0].unreadCount = 1
  server.navigation.eventCursor++
  const sidebar = [{ id: workspaceId, tabs: [], mark: "unread", home: "unread" }]
  assert.deepEqual(await reader.poll({ sidebar }), [])
})

test("a known project gains a workspace only after its ID collision clears", managed, async (t) => {
  const server = await fixture(t)
  await server.createProject()
  const reader = await browse(t, server)
  assert.deepEqual(
    reader.snapshot.projects.map((row) => row.id),
    ["project"]
  )

  await server.createWorkspace()
  const { navigation } = server
  const [workspace] = navigation.workspaces
  navigation.workspaces.push({ ...workspace, id: workspaceId.toUpperCase() })
  assert.deepEqual(await reader.poll({ sidebar: [] }), [])
  await assert.rejects(reader.open(sessionId), /Unknown workspace tab/)

  navigation.workspaces.pop()
  navigation.eventCursor++
  await expectAddition(reader)
})

test(
  "a normal user session may omit its creator, but agent or detached sessions stay out",
  managed,
  async (t) => {
    const server = await fixture(t)
    await server.createProject()
    const reader = await browse(t, server)
    await server.createWorkspace()
    const { navigation } = server
    const [home] = navigation.sessions
    assert.equal(home.createdBy, undefined)
    for (const fields of [
      { createdBy: "agent" },
      { createdByAgentId: sessionId },
      { createdByAgentMachineId: "local" },
      { isDetached: true },
      { origin: "external" },
      { cwd: home.cwd + "/different" },
      { latestBotMessage: "bot" }
    ]) {
      navigation.sessions = [{ ...home, ...fields }]
      navigation.eventCursor++
      assert.deepEqual(await reader.poll({ sidebar: [] }), [])
      await assert.rejects(reader.open(sessionId), /Unknown workspace tab/)
    }
    navigation.sessions = [home]
    navigation.eventCursor++
    await expectAddition(reader)
  }
)

async function expectAddition(reader, project) {
  const additions = await reader.poll({ sidebar: [], ...(project && { project_page: project }) })
  assert.ok(Array.isArray(additions))
  assert.equal(additions.length, 1)
  const [row] = additions
  assert.partialDeepStrictEqual(row, {
    id: workspaceId,
    name: "Review navigation",
    project: "Project",
    home: { id: sessionId, title: "Review navigation", harness: "codex" }
  })
  assert.deepEqual(row.tabs, [])

  const chat = await reader.open(row.home.id)
  assert.equal(chat.ok, true)
  assert.equal(chat.route, sessionId)
  assert.equal(chat.lines.at(-1).text, "private reply")
  assert.equal(chat.ticket, undefined)
}

async function browse(t, { home, navigation }) {
  const client = await managedClient(home, "read-only")
  t.after(() => client.close())
  assert.deepEqual(client.snapshot.workspaces, [])

  async function poll(expected) {
    const through = navigation.eventCursor
    let reply = await client.open("@sidebar")
    assert.deepEqual(reply, { route: "@sidebar", ok: true, waiting: true })
    while (reply.waiting) {
      await setImmediate(undefined, { signal: t.signal })
      reply = await client.open("@sidebar")
    }
    const { observed_ms: observed, additions = [], ...result } = JSON.parse(JSON.stringify(reply))
    assert.ok(Number.isSafeInteger(observed))
    assert.deepEqual(result, { route: "@sidebar", ok: true, through, ...expected })
    return additions
  }
  return { snapshot: client.snapshot, open: client.open, poll }
}

async function fixture(t) {
  const routes = {}
  const { home, root, pages, requests, detail } = await managedServer(t, { routes })
  const navigation = pages.get("/v1/navigation")
  const [project] = navigation.projects.splice(0)
  const checkouts = navigation.checkouts.splice(0)
  Object.assign(navigation, { workspaces: [], panes: [], sessions: [] })
  pages.delete(sessionPath)
  pages.delete(sessionPath + "/queue")

  routes["GET /v1/events/cursor"] = () => ({
    status: 200,
    body: { cursor: navigation.eventCursor }
  })
  routes["POST /v1/projects"] = ({ folderPath }) => {
    assert.equal(folderPath, root)
    navigation.projects.push(project)
    navigation.eventCursor++
    return { status: 201, body: project }
  }
  routes["POST /v1/workspaces"] = ({ workspace, session }) => {
    navigation.checkouts = checkouts
    const { response } = addSide(navigation, session)
    response.session.agentSessionId = detail.session.agentSessionId
    response.workspace = { ...workspace, ...response.workspace }
    navigation.workspaces.push(response.workspace)
    pages.set(sessionPath, { ...detail, session: response.session })
    pages.set(sessionPath + "/queue", [])
    return { status: 201, body: response }
  }

  t.after(() => {
    const writes = requests.filter((request) => !request.startsWith("GET "))
    assert.deepEqual(writes, ["POST /v1/projects", "POST /v1/workspaces"])
  })
  const peer = await otherClient(t, home, root)
  return { home, navigation, ...peer }
}

async function otherClient(t, home, root) {
  const { record, checkMachine } = await managedConnection(home, "interactive")
  const write = worktreeWriter(record, true, t, checkMachine)
  const body = workspaceBody({
    server: "local",
    project: "project",
    name: "Project",
    path: root,
    scratch: false,
    workspace: workspaceId,
    session: sessionId,
    harness: "codex",
    config: { model: "gpt-5.4" },
    text: "Review navigation"
  })
  return {
    createProject: () => write("POST", "projects", { folderPath: root }),
    createWorkspace: () => write("POST", "workspaces", body)
  }
}

test("large navigation updates only register rows in the delivered batch", () => {
  const additions = Array.from({ length: 22 }, (_, row) => ({
    id: "workspace-" + row,
    name: "Review",
    home: { id: "main-" + row },
    tabs: Array.from({ length: 64 }, (_item, tab) => ({
      id: "side-" + row + "-" + tab,
      title: "屋".repeat(255)
    }))
  }))
  let rest = [...additions]
  const delivered = []
  const pending = new Map(additions.map(({ id, tabs }) => ["other-" + id, tabs]))
  for (let batch = 0; batch < 8; batch++) {
    const reply = { route: "@sidebar", ok: true, sidebar: [] }
    const confirmed = []
    const plan = {
      additions: [...rest],
      tabs: new Map(pending),
      deferred: false,
      install() {
        for (const row of plan.additions) {
          confirmed.push(row.id)
          for (const tab of row.tabs) tab.folder = "tree:4095"
        }
        for (const id of plan.tabs.keys()) {
          confirmed.push(id)
          pending.delete(id)
        }
      }
    }
    const retry = publishArrivals(reply, plan)
    const rows = reply.additions ?? []
    assert.deepEqual(rows, rest.slice(0, rows.length))
    const ids = [...rows, ...reply.sidebar].map((row) => row.id)
    assert.deepEqual(confirmed, ids)
    assert.ok(ids.length)
    assert.ok(Buffer.byteLength(JSON.stringify(reply) + "\n") <= 1048576)
    delivered.push(...confirmed)
    rest = rest.slice(rows.length)
    if (!retry) break
  }
  assert.equal(rest.length, 0)
  assert.equal(pending.size, 0)
  assert.equal(delivered.length, 44)
  assert.equal(new Set(delivered).size, 44)
})
