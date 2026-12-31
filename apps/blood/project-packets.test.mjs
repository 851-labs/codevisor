import assert from "node:assert/strict"
import { createInterface } from "node:readline"
import { PassThrough } from "node:stream"
import { test } from "node:test"

import { launchPacket } from "./launch-packet.mjs"
import { localPacket } from "./mac/session.mjs"
import { projectPackets, projectRoute, sidebarPacket } from "./project-packets.mjs"
import { readerSession } from "./reader-session.mjs"
import { serveReader } from "./reader.mjs"
import { publishArrivals } from "./sidebar-arrivals.mjs"

const projects = Array.from({ length: 289 }, (_, i) => ({ id: "p-" + i, name: "工具 " + i }))
const project_stars = ["", "p-288", ...projects.slice(0, 160).map(({ id }) => id)]
const page = { projects, project_stars, can_star_projects: true }
const rows = projects.map(({ id }) => ({
  id,
  locations: Array.from(
    { length: id === "p-190" ? 277 : 1 },
    (_, i) => "/src/" + id + "/" + i + "/" + "林".repeat(1200)
  )
}))

async function reader(t, client) {
  const options = { profiles: () => () => ({}), palette: { files: [] }, interactive: true }
  const session = readerSession(client, options)
  const incoming = new PassThrough()
  const outgoing = new PassThrough()
  const stream = createInterface({ input: outgoing })
  const lines = stream[Symbol.asyncIterator]()
  const input = launchPacket(session.options)
  assert.equal(localPacket(session.options), input)
  const reading = serveReader(input, session.open, session.callbacks, incoming, outgoing)
  t.after(async () => {
    incoming.end()
    await reading
    stream.close()
    outgoing.destroy()
  })
  return async function next(route) {
    if (route) incoming.write(route + "\n")
    const { value, done } = await lines.next()
    assert.equal(done, false)
    assert.ok(Buffer.byteLength(value) + 1 < 1048576)
    return JSON.parse(value)
  }
}

async function drain(next, value) {
  const result = { choices: [], stars: [], rows: [], bots: [] }
  const tokens = new Set()
  while (value.project_next) {
    const route = "@project-page:" + value.project_next
    assert.equal(tokens.has(route), false)
    assert.equal(projectRoute(route), true)
    tokens.add(route)
    value = await next(route)
    assert.equal(value.route, route)
    assert.equal(value.ok, true)
    const keys = ["choices", "stars", "rows", "locations", "bots"].filter((key) => value[key])
    assert.equal(keys.length, 1)
    const key = keys[0]
    assert.ok(value[key].length > 0 && value[key].length <= 128)
    if (key === "locations") {
      const row = result.rows.at(-1)
      assert.equal(value.owner, row.id)
      row.locations.push(...value.locations)
    } else result[key].push(...value[key])
  }
  return result
}

test("connected launch reads every choice and favorite in order without invoking another server route", async (t) => {
  for (const connection of ["read-only", "interactive"]) {
    const snapshot = { ...page, connection, workspaces: [] }
    const next = await reader(t, { snapshot, open: assert.fail })
    const { navigation } = await next()
    assert.deepEqual(navigation.projects, [])
    assert.equal(navigation.can_star_projects, true)
    const token = "@project-page:" + navigation.project_next
    const guess = "@project-page:00000000-0000-4000-8000-000000000000"
    assert.deepEqual(await next(guess), { route: guess, ok: false })
    const result = await drain(next, navigation)
    assert.deepEqual(result.choices, projects)
    assert.deepEqual(result.stars, project_stars)
    assert.deepEqual(await next(token), { route: token, ok: false })
    assert.equal(snapshot.projects, projects)
  }
})

test("settings restores a long checkout list between two groups and retains Unicode paths", async (t) => {
  const next = await reader(t, {
    snapshot: { workspaces: [] },
    async open(route) {
      assert.equal(route, "@settings-projects")
      return { ok: true, route, project_rows: rows, clone_folder: "/dev" }
    }
  })
  await next()
  const header = await next("@settings-projects")
  assert.equal(header.clone_folder, "/dev")
  assert.deepEqual(header.project_rows, [])
  assert.deepEqual((await drain(next, header)).rows, rows)
})

test("large checkout lists split by bytes even when a group count fits in one page", async (t) => {
  const locations = rows[190].locations.slice(0, 120)
  const data = [
    { id: "a", locations },
    { id: "b", locations },
    { id: "c", locations }
  ]
  const next = await reader(t, {
    snapshot: {},
    open: async (route) => ({ ok: true, route, project_rows: data })
  })
  await next()
  const header = await next("@settings-projects")
  assert.ok(header.project_next)
  assert.deepEqual((await drain(next, header)).rows, data)
})

test("the sidebar reserves only the header and delivers the active arrival alongside the project list", async (t) => {
  const reply = { ok: true, route: "@sidebar", sidebar: [] }
  const arrivals = [{ id: "w", tabs: [] }]
  const changed = {
    ...page,
    selected: "",
    projects: Array.from({ length: 8500 }, (_, i) => ({ id: "p" + i, name: "A".repeat(144) }))
  }
  let installed = 0
  publishArrivals(reply, {
    projects: changed,
    additions: arrivals,
    tabs: new Map(),
    install() {
      installed++
    }
  })
  assert.equal(installed, 1)
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) > 1048576)
  const next = await reader(t, { snapshot: {}, open: async () => reply })
  await next()
  const header = await next("@sidebar")
  assert.deepEqual(header.additions, arrivals)
  assert.equal(header.project_page.selected, "")
  assert.equal(
    Buffer.byteLength(JSON.stringify(header)),
    Buffer.byteLength(JSON.stringify(sidebarPacket(reply)))
  )
  const result = await drain(next, header)
  assert.deepEqual(result.choices, changed.projects)
  assert.deepEqual(result.stars, project_stars)
})

test("addition and favorite receipts keep their selection without duplicating any writes", async (t) => {
  let added = 0
  let starred = 0
  const next = await reader(t, {
    snapshot: {},
    open: assert.fail,
    async addProject(route) {
      assert.equal(route, "@add-project:{}")
      added++
      return {
        ok: true,
        route: "@add-project",
        key: "job",
        project_page: { ...page, selected: "p-288" }
      }
    },
    async star() {
      starred++
      return { ok: true, route: "@project-star", key: "p-288", enabled: true, project_stars }
    }
  })
  await next()
  const saved = await next("@add-project:{}")
  assert.equal(saved.key, "job")
  assert.equal(saved.project_page.selected, "p-288")
  assert.deepEqual((await drain(next, saved)).choices, projects)
  const stars = await next("@project-star:{}")
  assert.equal(stars.enabled, true)
  assert.deepEqual((await drain(next, stars)).stars, project_stars)
  assert.deepEqual([added, starred], [1, 1])
})

test("bot project choices retain issued tokens and completeness", async (t) => {
  const choices = projects.map((p) => ({
    name: p.name,
    folder: "/src/" + p.id,
    attached: false,
    token: "token-" + p.id
  }))
  const next = await reader(t, {
    snapshot: {},
    open: assert.fail,
    botForm: async () => ({
      ok: true,
      route: "@bot-form",
      key: "editor",
      bot_projects: { incomplete: true, rows: choices }
    })
  })
  await next()
  const header = await next("@bot-form:{}")
  assert.deepEqual(header.bot_projects, { incomplete: true, rows: [] })
  assert.deepEqual((await drain(next, header)).bots, choices)
})

test("short replies stay inline and old tokens cannot read superseding batches or other connections", () => {
  const packets = projectPackets()
  const inline = { ok: true, route: "@settings-projects", project_rows: rows.slice(0, 2) }
  assert.equal(packets.pack(inline), inline)
  const empty = { projects: [] }
  assert.equal(packets.launch(empty), empty)
  const old = "@project-page:" + packets.launch(page).project_next
  const current = "@project-page:" + packets.pack({ ...inline, project_rows: rows }).project_next
  for (const invalid of [
    current + "x",
    current.toUpperCase(),
    current.slice(0, -1),
    "@project-page:../"
  ]) {
    assert.equal(projectRoute(invalid), false)
  }
  assert.equal(packets.take(old).ok, false)
  assert.equal(projectPackets().take(current).ok, false)
  assert.equal(packets.take(current).rows[0].id, "p-0")
  assert.equal(packets.take(current).ok, false)
})
