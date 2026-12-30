import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const patch = "PATCH /v1/bots/fern"

async function sample(t, mode = "interactive") {
  const { bot, register, routes } = botSetup()
  bot.mascot = { color: "sunny", hat: "none", eyewear: "none" }
  const edits = []
  routes[patch] = (request) => {
    edits.push(request)
    Object.assign(bot, request)
    return { status: 200, body: bot }
  }
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes })
  register(server.pages)
  const options = {
    nextBotMascot: { color: "sunny" },
    colors: [{ id: "sunny" }, { id: "sky" }],
    hats: [{ id: "none" }, { id: "beanie", swatches: [{ id: "red" }] }],
    eyewear: [{ id: "none" }]
  }
  server.pages.set("/v1/bot-mascots", options)
  let client
  if (portable) client = await worktree(server.root, { live: mode === "interactive" })
  else client = await managedClient(server.home, mode)
  t.after(() => client.close())
  await client.open("@bots")
  const home = await client.open("bot:fern")
  const form = (request) => client.botForm("@bot-form:" + JSON.stringify(request))
  const edit = { op: "edit", id: "fern", scope: home.bot_scope }
  const open = () => form(edit)
  const update = (reply, changes) =>
    form({
      op: "update",
      key: reply.key,
      request: { name: "Fern", look: reply.artwork.look, ...changes }
    })
  return { ...server, form, edit, bot, client, routes, open, update, options, edits }
}

test("renaming the selected bot preserves the home draft identity and does not rewrite the mascot", async (t) => {
  const { requests, open, update, client, edits, edit } = await sample(t)
  assert.equal(client.snapshot.bot_edit, true)
  const reply = await open()
  assert.equal(reply.name, "Fern")
  assert.equal(reply.selected_bot, "fern")
  assert.ok(reply.artwork.portrait)
  assert.equal(reply.artwork.look.color, "sunny")
  assert.ok(requests.every((x) => x.startsWith("GET ")))
  const saved = await update(reply, { name: "  Flora 🌿 " })
  assert.equal(saved.ok, true)
  assert.equal(saved.selected_bot, "fern")
  assert.equal(saved.bots[0].name, "Flora 🌿")
  assert.deepEqual(edits, [{ name: "Flora 🌿" }])
  const current = await client.open("bot:fern")
  assert.equal(current.bot_scope, edit.scope)
  assert.ok(!requests.some((x) => x.includes("capabilities")))
})

test("changing only the appearance sends validated accessories and keeps the name", async (t) => {
  const { open, update, edits, form } = await sample(t)
  const reply = await open()
  const look = { ...reply.artwork.look, color: "sky", hat: "beanie", hat_color: "red" }
  const picture = await form({ op: "look", key: reply.key, part: "portrait", look })
  assert.ok(picture.artwork.portrait)
  assert.equal((await update(reply, { look })).ok, true)
  assert.deepEqual(edits, [
    {
      mascot: {
        color: "sky",
        hat: "beanie",
        hatColor: "red",
        eyewear: "none",
        eyewearColor: "auto"
      }
    }
  ])
})

test("the edit form never accepts creation, changed handles, extra keys, an empty change or unsafe names", async (t) => {
  const { open, edit, form, update, requests } = await sample(t)
  for (const change of [
    { id: "other" },
    { scope: "wrong" },
    { key: "forged" },
    { op: "edit", extra: 1 }
  ])
    assert.equal((await form({ ...edit, ...change })).ok, false)
  const reply = await open()
  assert.equal((await form({ op: "create", key: reply.key, request: {} })).ok, false)
  for (const changes of [
    {},
    { name: " " },
    { name: "secret token=synthetic" },
    { isArchived: true },
    { name: "new", id: "other" }
  ])
    assert.equal((await update(reply, changes)).ok, false)
  await form({ key: reply.key, op: "close" })
  assert.equal((await update(reply, { name: "new" })).ok, false)
  assert.ok(requests.every((x) => x.startsWith("GET ")))
})

for (const change of [
  { name: "Other" },
  { isArchived: true },
  { createdAt: "2026-11-16T12:34:56.000Z" },
  { mascot: { hat: "none", eyewear: "none", color: "sky" } }
])
  test("editing is refused after drift in " + Object.keys(change)[0], async (t) => {
    const { bot, open, update, edits } = await sample(t)
    const reply = await open()
    Object.assign(bot, change)
    assert.equal((await update(reply, { name: "Flora" })).ok, false)
    assert.deepEqual(edits, [])
  })

test("changing the selected home or losing a mascot option cannot patch the bot", async (t) => {
  const { open, update, options, edits, client } = await sample(t)
  const reply = await open()
  options.colors[1].disabled = true
  assert.equal((await update(reply, { look: { ...reply.artwork.look, color: "sky" } })).ok, false)
  await client.open("@bots")
  assert.equal((await update(reply, { name: "Flora" })).ok, false)
  assert.deepEqual(edits, [])
})

test("a lost receipt reconciles the original change once without retrying a write", async (t) => {
  const { open, update, routes, bot, requests } = await sample(t)
  routes[patch] = (request) => {
    Object.assign(bot, request)
    return { disconnect: true }
  }
  const reply = await open()
  const changes = { name: "Flora" }
  assert.equal((await update(reply, changes)).reason, "unconfirmed")
  assert.equal((await update(reply, { name: "Moss" })).ok, false)
  assert.equal((await update(reply, changes)).ok, true)
  assert.equal((await update(reply, changes)).ok, false)
  assert.equal(requests.filter((x) => x === patch).length, 1)
})

test("an unexpected receipt and a missing persisted change stay unconfirmed", async (t) => {
  const { open, update, routes, bot, requests } = await sample(t)
  routes[patch] = () => ({ status: 200, body: { ...bot, id: "foreign", name: "Flora" } })
  const reply = await open()
  for (let i = 0; i < 2; i++)
    assert.equal((await update(reply, { name: "Flora" })).reason, "unconfirmed")
  assert.equal(requests.filter((x) => x === patch).length, 1)
})

test("read-only sessions expose no editing capability", async (t) => {
  const { client, requests } = await sample(t, "read-only")
  assert.equal(client.botForm, undefined)
  assert.equal(client.snapshot.bot_edit, undefined)
  assert.ok(requests.every((x) => x.startsWith("GET ")))
})
