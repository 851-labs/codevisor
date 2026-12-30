import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"

import { bundled, fake, installed } from "./settings-plugins-fixture.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"
import { expectFailure, load, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"
import { action, line, start } from "./settings-transport-fixture.mjs"

const secret = "private-fixture-value-7732"

function submit(panel, title, values = {}) {
  const request = action(panel, title)
  for (const item of request.fields) item.value = values[item.key] ?? item.value
  return request
}

function setup(server = installed({ headerNames: ["X-Team"] })) {
  const ctx = fake(server)
  ctx.secureFields = true
  ctx.consent = {
    recordCustom: (draft) => {
      assert.equal(ctx.writes.length, 0)
      ctx.receipt = draft
      return randomUUID()
    }
  }
  ctx.blocked = []
  ctx.blockedPublishers = () => ctx.blocked
  ctx.reply = () => {
    const patch = ctx.writes.at(-1).body
    if (patch.url) server.url = new URL(patch.url).href
    for (const field of ["authType", "command", "args", "oauthScope"]) {
      if (Object.hasOwn(patch, field)) server[field] = patch[field]
    }
    const http = server.transport === "http"
    const field = http ? "headerNames" : "environmentNames"
    const keys = new Set(server[field])
    for (const key of patch.removeHeaders ?? patch.removeEnv ?? []) keys.delete(key)
    for (const key of Object.keys(patch.headers ?? patch.env ?? {})) keys.add(key)
    server[field] = Array.from(keys)
    return structuredClone(server)
  }
  const service = settingsService({ plugins: pluginsPanel }, ctx)
  const click = (panel, title, values) => load(service, submit(panel, title, values))
  const details = async () => click(await load(service, start("plugins")), "Details")
  const open = async () => click(await details(), "Edit Server…")
  return { ctx, server, service, click, open, details }
}

test("custom server editing is unavailable for catalog, read-only, incomplete and ambiguous installs", async () => {
  for (const target of [
    bundled(),
    installed({ canEdit: false }),
    installed({ headerNames: ["Test", "TEST"] }),
    installed({ url: "https://foo:pass@example.invalid" })
  ]) {
    const { details, ctx } = setup(target)
    const panel = await details()
    assert.ok(panel.groups.length)
    assert.ok(!panel.actions.some((button) => button.title === "Edit Server…"))
    assert.deepEqual(ctx.writes, [])
  }
  const { ctx } = setup()
  for (const changes of [{ write: undefined }, { secureFields: false }, { consent: undefined }]) {
    const root = await pluginsPanel({ ...ctx, ...changes })
    const plugin = root.groups.flatMap((group) => group.rows).find((row) => row.title === "Issues")
    const detail = await plugin.actions[0].run()
    assert.ok(!detail.actions.some((item) => item.title === "Edit Server…"))
  }
})

test("replace a single protected header without reading or overwriting other values", async () => {
  const { ctx, server, open, click, service } = setup()
  const editor = await open()
  const form = await click(editor, "Replace…")
  assert.deepEqual(
    form.fields.map((item) => [item.title, item.secret, item.value]),
    [["Value", true, ""]]
  )
  const request = submit(form, "Save", { value: secret })
  assert.ok(request.confirmed)
  assert.deepEqual(service(line({ ...request, confirmed: false })), rejected)
  assert.deepEqual(ctx.writes, [])
  const panel = await load(service, request)
  assert.equal(panel.title, "Issues")
  assert.deepEqual(ctx.writes, [
    {
      method: "PATCH",
      path: "mcps/" + encodeURIComponent(server.id),
      body: { headers: { "X-Team": secret } },
      status: 200
    }
  ])
  assert.deepEqual(service(line(request)), rejected)
  assert.doesNotMatch(JSON.stringify(panel), new RegExp(secret))
  assert.equal(ctx.receipt, undefined)
})

test("add and remove name-bound values without resending the remainder", async () => {
  const { ctx, server, open, click } = setup()
  const form = await click(await open(), "Add…")
  const panel = await click(form, "Save", { key: "X-Region", value: secret })
  assert.equal(panel.title, server.name)
  assert.deepEqual(ctx.writes[0].body, { headers: { "X-Region": secret } })
  const editor = await click(panel, "Edit Server…")
  const remove = editor.groups[1].rows[0].actions[1]
  assert.ok(remove.destructive)
  assert.match(remove.confirm, /X-Region/)
  const saved = await click(editor, "Remove")
  assert.equal(saved.title, server.name)
  assert.deepEqual(ctx.writes[1].body, { removeHeaders: ["X-Region"] })
  assert.deepEqual(server.headerNames, ["X-Team"])
})

test("mixed-case duplicates and reserved headers are rejected before writing", async () => {
  for (const key of ["x-TEAM", "Authorization", "Content-Length", "X:Error"]) {
    const { ctx, click, open } = setup()
    const form = await click(await open(), "Add…")
    const error = await click(form, "Save", { key, value: secret })
    assert.ok(error.note)
    assert.deepEqual(ctx.writes, [])
    assert.doesNotMatch(JSON.stringify(error), new RegExp(secret))
  }
})

test("a command edit gets fresh consent and clears inherited environment variables", async () => {
  const { ctx, open, click, server } = setup(
    installed({
      transport: "stdio",
      url: undefined,
      command: "notes",
      args: ["night mode"],
      authType: "none",
      environmentNames: ["TEAM"]
    })
  )
  const form = await click(await open(), "Change…")
  assert.equal(form.fields[0].value, 'notes "night mode"')
  const review = await click(form, "Review", { location: "notes --profile new" })
  assert.deepEqual(ctx.writes, [])
  assert.ok(review.actions.some((item) => item.plugin_terms))
  assert.match(review.actions[1].confirm, /environment variables will be removed/)
  const result = await click(review, "Save")
  assert.equal(result.title, server.name)
  assert.deepEqual(ctx.receipt, {
    transport: "stdio",
    name: server.name,
    command: "notes",
    args: ["--profile", "new"],
    authType: "none"
  })
  assert.deepEqual(ctx.writes[0].body, {
    command: "notes",
    args: ["--profile", "new"],
    removeEnv: ["TEAM"]
  })
})

test("the endpoint can move within an origin with approval, preserving existing settings", async () => {
  const { ctx, open, click, server } = setup()
  const form = await click(await open(), "Change…")
  assert.equal(form.fields[0].value, "")
  const url = "https://private.invalid/new"
  const review = await click(form, "Review", { location: url })
  assert.deepEqual(ctx.writes, [])
  assert.match(review.actions[1].confirm, /existing credentials/)
  const result = await click(review, "Save")
  assert.equal(result.title, server.name)
  assert.equal(server.url, url)
  assert.equal(ctx.receipt.url, url)
  assert.deepEqual(ctx.writes[0].body, { url })
})

test("a service preserving the submitted address and a canonical readback agree on an origin root", async () => {
  const { ctx, open, click, server } = setup(installed({ url: "https://private.invalid/old" }))
  const form = await click(await open(), "Change…")
  const review = await click(form, "Review", { location: "https://PRIVATE.invalid:443" })
  const apply = ctx.reply
  ctx.reply = () => ({ ...apply(), url: "https://private.invalid" })
  const result = await click(review, "Save")
  assert.equal(result.title, server.name)
  assert.deepEqual(ctx.writes[0].body, { url: "https://private.invalid/" })
})

test("credential destinations cannot cross origins on edit", async () => {
  for (const location of [
    "https://private.invalid.other/",
    "http://127.0.0.1/",
    "https://private.invalid:9090",
    "https://name@private.invalid"
  ]) {
    const { ctx, open, click } = setup()
    const form = await click(await open(), "Change…")
    const denied = await click(form, "Review", { location })
    assert.ok(denied.note)
    assert.equal(ctx.receipt, undefined)
    assert.deepEqual(ctx.writes, [])
  }
})

test("changing authorization clears a previous bearer and keeps the client secret off screen", async () => {
  const { ctx, open, click } = setup()
  const menu = await click(await open(), "Configure…")
  const bearer = await click(menu, "Use Bearer Token…")
  assert.ok(bearer.fields[0].secret)
  const saved = await click(bearer, "Save", { bearerToken: secret })
  assert.doesNotMatch(JSON.stringify(saved), new RegExp(secret))
  assert.deepEqual(ctx.writes[0].body, { authType: "bearer", bearerToken: secret })
  const second = await click(await click(saved, "Edit Server…"), "Configure…")
  const oauth = await click(second, "Use OAuth…")
  assert.ok(oauth.fields.filter((item) => item.secret).length === 2)
  const fields = { oauthScope: "notes", oauthClientId: "sample-id", oauthClientSecret: secret }
  const ready = await click(oauth, "Save", fields)
  assert.doesNotMatch(JSON.stringify(ready), new RegExp(secret))
  assert.deepEqual(ctx.writes[1].body, { authType: "oauth", bearerToken: "", ...fields })
  const final = await click(await click(ready, "Edit Server…"), "Configure…")
  await click(await click(final, "Use None…"), "Save")
  assert.deepEqual(ctx.writes[2].body, { authType: "none", bearerToken: "" })
})

test("changed configuration or ownership blocks the next secret update", async () => {
  for (const change of [
    ({ server }) => {
      server.headerNames = []
    },
    ({ server }) => {
      server.url = "https://other.invalid/"
    },
    ({ server }) => {
      server.createdAt = "2025-02-01T03:04:05.000Z"
    },
    ({ server }) => {
      server.canEdit = false
    },
    ({ ctx }) => {
      ctx.blocked = ["Private.Invalid"]
    },
    ({ ctx }) => {
      ctx.info.id = "different"
    }
  ]) {
    const fixture = setup()
    const { ctx, open, click } = fixture
    const form = await click(await open(), "Replace…")
    change(fixture)
    const result = await click(form, "Save", { value: secret })
    assert.ok(result.note)
    assert.deepEqual(ctx.writes, [])
  }
})

test("lost or incorrect confirmations remain unconfirmed without retrying", async () => {
  for (const change of [
    (result) => {
      result.id = "replaced"
    },
    (result) => {
      result.headerNames = []
    },
    (result, server) => {
      server.headerNames = []
    },
    () => {
      throw new Error(secret)
    }
  ]) {
    const { ctx, open, click, service, server } = setup()
    const reply = ctx.reply
    ctx.reply = () => {
      const result = reply()
      change(result, server)
      return result
    }
    const form = await click(await open(), "Replace…")
    await expectFailure(service, submit(form, "Save", { value: secret }), "unconfirmed")
    assert.equal(ctx.writes.length, 1)
  }
})
