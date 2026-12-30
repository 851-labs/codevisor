import assert from "node:assert/strict"
import { mkdir, rename } from "node:fs/promises"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

async function start(t, readonly = false) {
  const sample = botSetup()
  const { bot, register, routes } = sample
  bot.mascot = { color: "sky", hat: "none", eyewear: "none" }
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes })
  register(server.pages)
  server.pages.set("/v1/bot-mascots", {
    nextBotMascot: { color: "sky" },
    colors: [{ id: "sky" }],
    hats: [{ id: "none" }],
    eyewear: [{ id: "none" }]
  })
  const session = await registerSession(sample, server.pages, server.root)
  let client
  if (portable) client = await worktree(server.root, { live: !readonly })
  else client = await managedClient(server.home, readonly ? "read-only" : "interactive")
  t.after(() => client.close())
  await client.open("@bots")
  const home = await client.open("bot:fern")
  const form = (body) => client.botForm("@bot-form:" + JSON.stringify(body))
  const open = () => form({ op: "edit", id: "fern", scope: home.bot_scope })
  const pick = ({ key, config }, fields = {}) =>
    form({
      key,
      op: "session-choice",
      ticket: config.ticket,
      field: "model",
      value: "gpt-5.3-codex",
      ...fields
    })
  return { ...sample, ...server, ...session, open, pick, form, client, home }
}

test("edit bot loads the bound model and reasoning without exposing the account, conversation or path", async (t) => {
  const s = await start(t)
  const reply = await s.open()
  assert.equal(reply.ok, true)
  assert.equal(reply.config.model.current, "gpt-5.4")
  assert.equal(reply.config.parameters[0].current, "high")
  assert.ok(reply.config.ticket)
  assert.doesNotMatch(JSON.stringify(reply), /private-|Hello|fern-directory/)
  assert.ok(s.requests.every((x) => x.startsWith("GET ")))
  assert.ok(!s.requests.some((x) => x.includes("capabilities")))
})

test("each immediate session change issues a fresh choice and preserves the bot home scope", async (t) => {
  const s = await start(t)
  const editor = await s.open()
  const first = await s.pick(editor)
  assert.equal(first.ok, true)
  assert.equal(first.config.model.current, "gpt-5.3-codex")
  assert.notEqual(first.config.ticket, editor.config.ticket)
  assert.equal((await s.pick(editor)).ok, false)
  const second = await s.pick(first, { field: "effort", value: "medium" })
  assert.equal(second.config.parameters[0].current, "medium")
  assert.equal(second.config.model.current, "gpt-5.3-codex")
  assert.ok(s.changes[0].clientActionId)
  assert.notEqual(s.changes[0].clientActionId, s.changes[1].clientActionId)
  assert.deepEqual(
    s.requests.filter((x) => !x.startsWith("GET ")),
    [s.post, s.post]
  )
  assert.equal((await s.form({ op: "close", key: editor.key })).ok, true)
  const home = await s.client.open("bot:fern")
  assert.equal(home.bot_scope, s.home.bot_scope)
  assert.ok(home.ticket && s.home.ticket && home.ticket !== s.home.ticket)
})

test("read-only bot home cannot edit model options", async (t) => {
  const s = await start(t, true)
  if (process.platform === "win32") assert.equal((await s.open()).ok, false)
  else assert.equal(s.client.botForm, undefined)
  assert.ok(s.requests.every((x) => x.startsWith("GET ")))
})

test("unsupported fields, stale editors, extra keys and unchanged selections never post", async (t) => {
  const s = await start(t)
  const editor = await s.open()
  for (const fields of [
    { field: "mode" },
    { field: "effort" },
    { key: "foreign" },
    { ticket: "missing" },
    { session: "foreign" },
    { value: "gpt-5.4" },
    { value: "different" }
  ]) {
    assert.equal((await s.pick(editor, fields)).ok, false)
  }
  await s.open()
  assert.equal((await s.pick(editor)).ok, false)
  assert.equal(s.changes.length, 0)
})

for (const [name, change] of [
  ["session rollback", (s) => s.page.eventCursor--],
  ["navigation rollback", (s) => s.navigation.eventCursor--],
  ["private session", (s) => (s.page.session.metadata = { private: true })],
  ["hidden option", (s) => (s.configOptions[0].options[1].hidden = true)],
  ["approval pending", (s) => (s.page.session.pendingPlanApproval = true)],
  ["changed selection", (s) => (s.configOptions[1].currentValue = "medium")],
  ["renamed bot", (s) => (s.bot.name = "Other")],
  ["foreign account", (s) => (s.page.session.harnessAccountId = "changed")],
  [
    "agent replacement",
    (s) => {
      s.page.session.agentSessionId = "next"
      s.session.agentSessionId = "next"
    }
  ],
  ["queued work", (s) => s.pages.set("/v1/sessions/fern-session/queue", [{}])],
  [
    "checkout replacement",
    async (s) => {
      await rename(s.path, s.path + "-old")
      await mkdir(s.path)
    }
  ]
]) {
  test("bot model change is rejected after " + name, async (t) => {
    const s = await start(t)
    const editor = await s.open()
    await change(s)
    assert.equal((await s.pick(editor)).ok, false)
    assert.equal(s.changes.length, 0)
  })
}

for (const result of ["disconnect", "wrong field", "missing persistence"]) {
  test("bot model change cannot be replayed after " + result, async (t) => {
    const s = await start(t)
    const editor = await s.open()
    const post = s.routes[s.post]
    s.routes[s.post] = (body) => {
      if (result === "missing persistence") {
        const configOptions = structuredClone(s.configOptions)
        configOptions[0].currentValue = body.value
        return { status: 202, body: { configId: "model", configOptions } }
      }
      const response = post(body)
      if (result === "disconnect") return { disconnect: true }
      response.body.configId = "effort"
      return response
    }
    assert.equal((await s.pick(editor)).ok, false)
    assert.equal((await s.pick(editor)).ok, false)
    const fresh = await s.form({ op: "session-options", key: editor.key })
    assert.equal(
      fresh.config.model.current,
      result === "missing persistence" ? "gpt-5.4" : "gpt-5.3-codex"
    )
    assert.equal(s.requests.filter((x) => x === s.post).length, 1)
  })
}
