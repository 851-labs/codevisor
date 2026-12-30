import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { fake, installed } from "./settings-plugins-fixture.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"
import { expectFailure, load, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"
import { action, line, mutations, page, pipe, start } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const marker = "test-value-327"
const url = "https://example.invalid/endpoint"
const input = { name: "Notebooks", location: url }

function select(panel, title, values = {}) {
  const request = action(panel, title)
  for (const entry of request.fields) entry.value = values[entry.key] ?? entry.value
  return request
}

function receipt(request) {
  const { name, transport, authType, oauthScope, url: destination, command, args = [] } = request
  return installed({
    name,
    transport,
    authType,
    oauthScope,
    url: destination,
    command,
    args,
    headerNames: Object.keys(request.headers ?? {}),
    environmentNames: Object.keys(request.env ?? {})
  })
}

function fixture() {
  const state = fake()
  state.secureFields = true
  state.blockedPublishers = () => state.blocked
  state.blocked = []
  state.consent = {
    recordCustom: (request) => {
      assert.ok(!state.writes.some((entry) => entry.path === "mcps"))
      state.recorded = structuredClone(request)
      return randomUUID()
    }
  }
  state.reply = () => {
    const { path, body } = state.writes.at(-1)
    if (path === "mcps/detect-auth")
      return { authType: "oauth", suggestedName: "Notebooks", detail: marker }
    const server = receipt(body)
    state.data.mcps.push(structuredClone(server))
    return server
  }
  const service = settingsService({ plugins: pluginsPanel }, state)
  const next = (panel, button, values) => load(service, select(panel, button, values))
  const open = async (method = "Use HTTP") => {
    const home = await load(service, start("plugins"))
    const transport = await next(home, "Add MCP…")
    return next(transport, method)
  }
  return { state, service, open, next }
}

test("a custom MCP requires interactive access, protected fields and durable consent", async () => {
  for (const override of [{ write: undefined }, { secureFields: false }, { consent: undefined }]) {
    const { state } = fixture()
    const home = await pluginsPanel({ ...state, ...override })
    assert.equal(
      home.actions.some((item) => item.title === "Add MCP…"),
      false
    )
    assert.deepEqual(state.writes, [])
  }
})

test("HTTP authorization detection is optional, confirmed and separate from creation", async () => {
  const { state, service, open, next } = fixture()
  const editor = await open()
  const detect = select(editor, "Detect Authorization", { location: url })
  assert.equal(detect.confirmed, true)
  assert.deepEqual(service(line({ ...detect, confirmed: false })), rejected)
  assert.deepEqual(state.writes, [])
  const review = await load(service, detect)
  assert.match(JSON.stringify(review), /Detected authorization/)
  assert.match(JSON.stringify(review), /Notebooks/)
  assert.doesNotMatch(JSON.stringify(review), new RegExp(marker))
  assert.equal(state.recorded, undefined)
  assert.deepEqual(state.writes, [
    { method: "POST", path: "mcps/detect-auth", body: { url }, status: 200 }
  ])
  const fields = await next(review, "Advanced…")
  assert.ok(fields.fields.filter((item) => item.secret).every((item) => item.value === ""))
  const client = {
    oauthScope: "offline_access",
    oauthClientId: "test-client",
    oauthClientSecret: marker
  }
  const result = await next(fields, "Add Server", client)
  assert.equal(result.title, input.name)
  assert.deepEqual(state.writes[1], {
    method: "POST",
    path: "mcps",
    body: { name: input.name, transport: "http", url, authType: "oauth", ...client },
    status: 201
  })
  assert.doesNotMatch(JSON.stringify([state.recorded, result]), new RegExp(marker))
})

test("bearer settings keep headers and tokens out of the panel and consent", async () => {
  const { state, service, open, next } = fixture()
  const review = await next(await open(), "Bearer Token", input)
  assert.deepEqual(
    review.fields.map((field) => [field.key, field.secret, field.required]),
    [["bearerToken", true, true]]
  )
  const fields = await next(review, "Advanced…")
  const add = select(fields, "Add Server", {
    bearerToken: marker,
    headerName1: "X-Team",
    headerValue1: marker
  })
  assert.deepEqual(service(line({ ...add, confirmed: false })), rejected)
  assert.equal(state.recorded, undefined)
  const result = await load(service, add)
  assert.equal(result.title, input.name)
  assert.deepEqual(state.writes, [
    {
      method: "POST",
      path: "mcps",
      body: {
        name: input.name,
        url,
        authType: "bearer",
        bearerToken: marker,
        transport: "http",
        headers: { "X-Team": marker }
      },
      status: 201
    }
  ])
  assert.deepEqual(service(line(add)), rejected)
  assert.doesNotMatch(JSON.stringify([state.recorded, result]), new RegExp(marker))
})

test("local commands preview the public arguments and keep environment values protected", async () => {
  const { state, open, next } = fixture()
  const review = await next(await open("Use STDIO"), "Continue", {
    name: "My notes",
    location: 'notes --profile "Night Shift"'
  })
  const add = review.actions.find((item) => item.title === "Add Server")
  assert.match(add.confirm, /run the command/)
  assert.match(add.confirm, /notes --profile Night Shift/)
  const vars = await next(review, "Environment Variables…")
  const item = vars.fields.find((field) => field.key === "envValue1")
  assert.ok(item.secret)
  const result = await next(vars, "Add Server", { envName1: "TEAM_ID", envValue1: marker })
  assert.equal(result.title, "My notes")
  const body = {
    name: "My notes",
    transport: "stdio",
    command: "notes",
    args: ["--profile", "Night Shift"],
    authType: "none"
  }
  assert.deepEqual(state.recorded, body)
  assert.deepEqual(state.writes[0].body, { ...body, env: { TEAM_ID: marker } })
  assert.doesNotMatch(JSON.stringify(result), new RegExp(marker))
})

test("invalid commands and credentials never reach consent or plugin transport", async () => {
  const { state, open, next } = fixture()
  for (const location of [
    "http://external.invalid",
    "https://name:pass@example.invalid",
    "https://example.invalid?apiKey=private"
  ]) {
    const warning = await next(await open(), "Detect Authorization", { location })
    assert.ok(warning.note)
    assert.ok(!JSON.stringify(warning).includes(location))
  }
  const rejectedCommand = await next(await open("Use STDIO"), "Continue", {
    name: "Notes",
    location: "notes --token " + marker
  })
  assert.ok(rejectedCommand.note)
  assert.doesNotMatch(JSON.stringify(rejectedCommand), new RegExp(marker))
  const review = await next(await open(), "Bearer Token", input)
  const retry = await next(review, "Add Server", { bearerToken: "not valid!" })
  assert.ok(retry.note)
  assert.equal(retry.fields[0].value, "")
  assert.equal(state.recorded, undefined)
  assert.deepEqual(state.writes, [])
})

test("duplicate names, revoked access, changed server and failed consent prevent installation", async () => {
  for (const change of [
    (state) => state.data.mcps.push(installed({ name: "notebooks" })),
    (state) => state.data.mcps.push({ id: "unknown" }),
    (state) => {
      state.blocked = ["Example.Invalid"]
    },
    (state) => {
      state.blocked = [null]
    },
    (state) => {
      state.info.machineId = "changed"
    },
    (state) => {
      state.consent.recordCustom = () => false
    },
    (state) => {
      state.consent.recordCustom = () => {
        throw new Error(marker)
      }
    }
  ]) {
    const { state, open, next } = fixture()
    const review = await next(await open(), "No Authorization", input)
    change(state)
    const warning = await next(review, "Add Server")
    assert.ok(warning.note)
    assert.doesNotMatch(JSON.stringify(warning), new RegExp(marker))
    assert.equal(state.recorded, undefined)
    assert.deepEqual(state.writes, [])
  }
})

test("unconfirmed creation and changed configuration do not retry or open unrelated details", async () => {
  for (const change of [
    (state, server) => {
      server.id = "other"
    },
    (state, server) => {
      server.url = url + "/new"
    },
    (state, server) => {
      server.headerNames = ["X-Other"]
    },
    (state, server) => {
      server.authType = "oauth"
    },
    (state) => {
      state.data.mcps[0].url = url + "/new"
    },
    (state) => {
      state.data.mcps[0].catalogId = "example.invalid/one"
    },
    (state) => {
      state.data.mcps = []
    },
    (state) => {
      state.blocked = ["example.invalid"]
    },
    () => {
      throw new Error(marker)
    }
  ]) {
    const { state, service, open, next } = fixture()
    const review = await next(await open(), "No Authorization", input)
    const reply = state.reply
    state.reply = () => {
      const server = reply()
      change(state, server)
      return server
    }
    await expectFailure(service, action(review, "Add Server"), "unconfirmed")
    assert.equal(state.writes.length, 1)
  }
})

test(
  "managed HTTP setup records consent before creation and only sends confirmed requests",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const routes = {}
    const server = await managedServer(t, { routes })
    const { pages, home } = server
    const file = join(
      home,
      "Library",
      "Application Support",
      "Codevisor Blood",
      "plugin-consent.json"
    )
    pages.set("/v1/mcps", [])
    pages.set("/v1/sync/mcp-overlays", { namespace: "mcp-overlays", entries: [] })
    const detect = "POST /v1/mcps/detect-auth"
    const create = "POST /v1/mcps"
    routes[detect] = (body) => {
      assert.deepEqual(body, { url })
      return {
        status: 200,
        body: { authType: "bearer", detail: marker, suggestedName: input.name }
      }
    }
    let saved
    routes[create] = (body) => {
      saved = JSON.parse(readFileSync(file, "utf8"))
      assert.deepEqual(body, {
        name: input.name,
        transport: "http",
        url,
        authType: "bearer",
        bearerToken: marker
      })
      const item = receipt(body)
      pages.set("/v1/mcps", [item])
      return { status: 201, body: item }
    }
    for (const mode of ["read-only", "interactive"]) {
      const client = await managedClient(home, mode)
      t.after(() => client.close())
      const open = await pipe(t, client.open)
      const homePage = await page(open, start("plugins"))
      if (mode === "read-only") {
        assert.ok(!homePage.actions.some((button) => button.title === "Add MCP…"))
        continue
      }
      const choice = await page(open, action(homePage, "Add MCP…"))
      const editor = await page(open, action(choice, "Use HTTP"))
      const request = select(editor, "Detect Authorization", { location: url })
      assert.equal((await open(line({ ...request, confirmed: false }))).ok, false)
      assert.deepEqual(mutations(server), [])
      const review = await page(open, request)
      const add = select(review, "Add Server", { bearerToken: marker })
      assert.equal((await open(line({ ...add, confirmed: false }))).ok, false)
      assert.deepEqual(mutations(server), [detect])
      const result = await page(open, add)
      assert.equal(result.title, input.name)
      assert.doesNotMatch(JSON.stringify([saved, review, result]), new RegExp(marker))
      assert.equal((await open(line(add))).ok, false)
    }
    assert.deepEqual(mutations(server), [detect, create])
    assert.equal(saved.entries.length, 1)
    assert.equal(saved.entries[0].body.pluginId, "custom:example.invalid")
  }
)
