import assert from "node:assert/strict"
import { createInterface } from "node:readline"
import { PassThrough } from "node:stream"
import { setImmediate } from "node:timers/promises"

import { inspectorImages } from "./inspector-images.mjs"
import { relayLibraries } from "./mac/relay-fixture.mjs"
import { machineReader } from "./machine-reader.mjs"
import { readerSession } from "./reader-session.mjs"
import { serveReader } from "./reader.mjs"
import { remoteFixture } from "./remote-chat-fixture.mjs"

const lib = await relayLibraries()
const mac = { skip: process.platform === "win32", timeout: 60000 }
const choice = { harness: "codex", model: "large", project: "project" }

async function fixture(t, overrides = {}, assets = {}) {
  const f = await remoteFixture(lib, { git: true, echo: true })
  const { context, account, pair } = f
  t.after(() => pair.controller.abort())
  const machines = account.machines.map((m, i) => ({
    id: m.serverId,
    name: m.name,
    online: m.online,
    isCurrent: i === 0
  }))
  const api = {
    ...context,
    mode: "interactive",
    live: true,
    async checkedRead(path) {
      if (path === "feature-flags" && f.data.localFeedFlags) return f.data.localFeedFlags()
      if (path === "sandboxes") return []
      assert.equal(path, "machines")
      return { machines: structuredClone(machines) }
    },
    async checkMachine() {
      return context.info
    },
    ...(typeof overrides === "function" ? overrides(f, machines) : overrides)
  }
  const snapshot = { connection: "interactive", workspaces: [] }
  const images = inspectorImages({ signal: context.signal })
  const fleet = machineReader(api, snapshot, { retain: images.retain, ...assets })
  const local = []
  const options = { profiles: () => () => ({}), palette: { files: [] }, interactive: true }
  const client = {
    fleet,
    snapshot,
    async open(route) {
      local.push(route)
      return { route, ok: true }
    },
    async submit() {
      local.push("send")
    }
  }
  const session = readerSession(client, options)
  const incoming = new PassThrough()
  const outgoing = new PassThrough()
  const stream = createInterface({ input: outgoing })
  const lines = stream[Symbol.asyncIterator]()
  const reading = serveReader("{}", session.open, session.callbacks, incoming, outgoing)
  t.after(async () => {
    incoming.end()
    await reading
    stream.close()
    outgoing.destroy()
  })
  async function next(line) {
    if (line) incoming.write(line + "\n")
    const { value, done } = await lines.next()
    assert.equal(done, false)
    assert.ok(Buffer.byteLength(value) < 1048576)
    return JSON.parse(value)
  }
  await next()
  async function list() {
    const reply = await next("@machines")
    assert.equal(reply.ok, true)
    assert.equal(reply.machine_choices.length, 1)
    return reply.machine_choices[0]
  }
  async function join() {
    const row = await list()
    const route = "@join:" + row.key
    const reply = await next(route)
    assert.equal(reply.route, route)
    assert.equal(reply.ok, true)
    return reply
  }
  return { ...f, next, join, list, machines, fleet, api, local, snapshot, images }
}

async function prepared(next, key, selection = choice) {
  const relay = (line) => next("@peer:" + key + ":" + line)
  await relay("@models-refresh")
  for (const route of ["@models", "@parameters:" + JSON.stringify(selection)]) {
    for (let i = 0; i < 100; i++) {
      const reply = await relay(route)
      assert.equal(reply.route, route)
      assert.equal(reply.ok, true)
      if (!reply.waiting) {
        assert.equal(reply.catalog[0].id, "codex")
        break
      }
      await setImmediate()
      assert.ok(i < 99)
    }
  }
  return relay
}

async function activeOffice(t, runLocation, assets) {
  const f = await fixture(t, {}, assets)
  const { machine_page: page } = await f.join()
  const relay = await prepared(f.next, page.key)
  const fields = {
    ...choice,
    text: "Open the drawings.",
    run_location: runLocation,
    effort: "high",
    ticket: page.launch,
    retry: false,
    files: []
  }
  const result = await relay("@launch:" + JSON.stringify(fields))
  assert.equal(result.delivery, "accepted")
  const room = f.fleet.resolve(page.key)
  const id = result.workspace.home.id
  return {
    ...f,
    launch: result,
    key: page.key,
    room,
    relay,
    id,
    nav: f.data.nav,
    original: room.routes.get(id)
  }
}

export { mac, choice, fixture, prepared, activeOffice }
