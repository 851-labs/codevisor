import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { describe, test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { sessionId } from "../delivery-fixture.mjs"
import { generalPreferences } from "../general-preferences.mjs"
import { readerSession } from "../reader-session.mjs"
import { submission } from "../reader.mjs"
import { managedClient, worktree } from "../worktree.mjs"
import { managedServer } from "./managed-fixture.mjs"
import { localSession } from "./session.mjs"

async function modelResult(open) {
  const deadline = AbortSignal.timeout(10000)
  let result = await open("@models")
  while (result.waiting) {
    await setImmediate(undefined, { signal: deadline })
    result = await open("@models")
  }
  return result
}

async function start(t, mode) {
  const server = await managedServer(t)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  return { ...server, client }
}

function send(client, ticket) {
  const request = {
    ticket,
    session: sessionId,
    text: "Just a local test.",
    files: [],
    retry: false
  }
  return submission("@send:" + JSON.stringify(request), client.submit)
}

describe(
  "a Mac connected to the managed Codevisor service",
  { skip: process.platform === "win32" },
  () => {
    test("connection choice is mandatory and cannot be mixed with development options", async (t) => {
      const { root, home, requests } = await managedServer(t)
      for (const value of [undefined, null, false, "live", "sample", { live: true }])
        await assert.rejects(managedClient(home, value), /mode/)
      assert.deepEqual(requests, [])
      await assert.rejects(worktree(root, { live: true }), /identity/)
      assert.ok(requests.every((r) => ["GET /v1/health", "GET /v1/info"].includes(r)))
    })

    test("browse loads conversations without provider probes, uploads or writes", async (t) => {
      const { client, requests, home, prompts, files } = await start(t, "read-only")
      assert.equal(client.snapshot.workspaces[0].home.id, sessionId)
      assert.equal(client.snapshot.can_add_project, undefined)
      assert.equal(client.snapshot.workspaces[0].side_project, undefined)
      const page = await client.open(sessionId)
      assert.equal(page.lines[0].text, "private prompt")
      assert.equal(page.ticket, undefined)
      for (const name of [
        "submit",
        "start",
        "addProject",
        "attention",
        "rename",
        "archive",
        "toggle",
        "favicon",
        "initialUpdates",
        "botForm"
      ])
        assert.equal(client[name], undefined, name)
      for (const route of [
        "@updates",
        "@harnesses",
        "@harness-refresh",
        "@models",
        "@models-refresh",
        "@parameters:x"
      ])
        await assert.rejects(client.open(route))
      assert.equal((await send(client, "fake")).ok, false)
      await client.verify()
      assert.deepEqual(files, [])
      assert.deepEqual(prompts, [])
      assert.equal(existsSync(join(home, "Library")), false)
      const allowed = new Set(
        [
          "health",
          "info",
          "navigation",
          "machines",
          "feature-flags",
          "sync/workspace-sections",
          "sync/client-preferences",
          "sessions/" + sessionId
        ].map((path) => "GET /v1/" + path)
      )
      assert.deepEqual(
        requests.filter((r) => !allowed.has(r)),
        []
      )
    })

    test("interactive connection sends one prompt through the verified workspace", async (t) => {
      const { client, requests, prompts, detail } = await start(t, "interactive")
      assert.equal(client.toggle, undefined)
      assert.equal(client.snapshot.has_harnesses, false)
      assert.equal(
        requests.some((r) => /capabilities|sandbox-profiles|harnesses/.test(r)),
        false
      )
      const page = await client.open(sessionId)
      assert.ok(page.ticket)
      assert.equal((await send(client, page.ticket)).delivery, "accepted")
      await send(client, page.ticket)
      assert.deepEqual(
        prompts.map((p) => [p.text, p.messageId]),
        [["Just a local test.", page.ticket]]
      )
      assert.deepEqual(
        requests.filter((r) => !r.startsWith("GET ")),
        ["POST /v1/sessions/" + sessionId + "/prompt"]
      )
      detail.items.push(
        {
          ...detail.items[0],
          id: randomUUID(),
          sequence: 3,
          text: prompts[0].text,
          messageId: page.ticket
        },
        { ...detail.items[1], id: randomUUID(), sequence: 4, text: "Reply" }
      )
      detail.conversation = detail.items.map(({ id, role, text, createdAt, isGenerating }) => ({
        id,
        role,
        text,
        createdAt,
        isGenerating
      }))
      detail.eventCursor += 2
      const settled = await client.open(sessionId)
      assert.equal(settled.confirmed, page.ticket)
      assert.equal(settled.lines.at(-1).text, "Reply")
      assert.ok(settled.ticket && settled.ticket !== page.ticket)
      assert.equal(
        requests.some((r) => r.includes("capabilities")),
        false
      )
    })

    test("the installed picker only inspects on refresh and recovers from empty and failed reads", async (t) => {
      const path = "/v1/capabilities"
      const routes = { ["GET " + path]: () => ({ status: 503, body: {} }) }
      const { home, pages, requests } = await managedServer(t, { routes })
      const { open, callbacks } = await localSession(home, "interactive", {
        aliases: { fileNames: {}, fileExtensions: {} },
        icons: {},
        harnesses: [],
        artwork: []
      })
      t.after(() => callbacks.close())
      const reads = () => requests.filter((r) => r === "GET " + path).length
      const refresh = "@models-refresh"
      const waiting = { route: refresh, ok: true, waiting: true }
      const unavailable = { route: "@models", ok: false }
      assert.deepEqual(await open("@models"), unavailable)
      assert.equal(reads(), 0)

      assert.deepEqual(await open(refresh), waiting)
      assert.deepEqual(await open(refresh), waiting)
      const empty = { route: "@models", ok: true, catalog: [] }
      assert.deepEqual(await modelResult(open), empty)
      pages.delete(path)
      assert.deepEqual(await open("@models"), empty)
      assert.equal(reads(), 1)

      assert.deepEqual(await open(refresh), waiting)
      assert.deepEqual(await modelResult(open), unavailable)
      assert.deepEqual(await open("@models"), unavailable)
      assert.equal(reads(), 2)

      const harness = { id: "local", name: "Local", readiness: { state: "ready" } }
      const configOptions = [{ id: "model", currentValue: "one", options: [{ value: "one" }] }]
      pages.set(path, { harnesses: [{ harness, configOptions }] })
      assert.deepEqual(await open(refresh), waiting)
      const result = await modelResult(open)
      assert.equal(result.catalog[0].models[0].id, "one")
      assert.equal(reads(), 3)
      assert.ok(requests.every((r) => r.startsWith("GET ")))
    })

    test("a new owner, service or machine invalidates a previously verified Send", async (t) => {
      for (const change of ["machine", "service", "record", "version"]) {
        const { client, home, record, pages, prompts } = await start(t, "interactive")
        const { ticket } = await client.open(sessionId)
        assert.ok(ticket)
        if (change === "machine") pages.get("/v1/info").machineId = "replacement"
        if (change === "service") pages.get("/v1/health").appOwned = false
        if (change === "version")
          for (const key of ["info", "health"]) pages.get("/v1/" + key).version = "other"
        if (change === "record")
          await writeFile(
            join(home, ".codevisor/data/server-port.json"),
            JSON.stringify({ ...record, bootId: "new" })
          )
        await assert.rejects(client.verify())
        await assert.rejects(client.open(sessionId))
        assert.notEqual((await send(client, ticket)).delivery, "accepted")
        assert.deepEqual(prompts, [], change)
      }
    })

    test("only interactive sessions hand writable actions and file staging to the reader", async (t) => {
      for (const mode of ["read-only", "interactive"]) {
        const { client, home } = await start(t, mode)
        const { options, open, callbacks } = readerSession(client, {
          profiles: client.profiles,
          palette: { files: [], decorate() {} },
          interactive: true
        })
        const writable = mode === "interactive"
        assert.equal(options.navigation.connection, mode)
        assert.equal(options.navigation.checkout, undefined)
        assert.equal(options.navigation.can_favorite, writable)
        assert.ok(!JSON.stringify(options).includes(home))
        assert.equal(Boolean(callbacks.files), writable)
        assert.equal(Boolean(callbacks.start), writable)
        assert.equal(Boolean(callbacks.submit), writable)
        assert.equal(Boolean(callbacks.toggle), false)
        const reply = await open(sessionId)
        assert.equal(Boolean(reply.ticket), writable)
      }
    })

    test("private Mac preferences never use the development profile", async (t) => {
      const { client, home } = await start(t, "read-only")
      const preferences = generalPreferences(client.profiles)
      assert.equal(preferences.load().preferences_error, false)
      assert.equal(preferences.change('@preferences:{"key":"appearance","value":"dark"}').ok, true)
      const second = await managedClient(home, "read-only")
      t.after(() => second.close())
      assert.equal(generalPreferences(second.profiles).load().preferences.appearance, "dark")
      assert.equal(generalPreferences(home).load().preferences.appearance, "system")
      assert.equal(existsSync(join(home, "tmp")), false)
      assert.ok(
        existsSync(
          join(home, "Library/Application Support/Codevisor Blood/general-preferences.json")
        )
      )
    })
  }
)
