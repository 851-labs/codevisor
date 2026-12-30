import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PassThrough, Readable } from "node:stream"
import { describe, test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { chat as chatFixture, sessionId } from "./delivery-fixture.mjs"
import { draftService } from "./draft-service.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { localProfile } from "./mac/profile.mjs"
import { localSession } from "./mac/session.mjs"
import { serveReader } from "./reader.mjs"

const route = "@draft"
const rejected = { route, ok: false }
const art = {
  aliases: { fileNames: {}, fileExtensions: {} },
  icons: {},
  harnesses: [],
  artwork: []
}
function frame(chat = "", key = "", text = "", scope = "") {
  return route + ":" + JSON.stringify({ chat, key, text, scope })
}

async function exchange(client, ...commands) {
  const incoming = Readable.from([Buffer.from(commands.join("\n") + "\n")])
  const outgoing = new PassThrough()
  const received = []
  outgoing.on("data", (x) => received.push(x))
  try {
    await serveReader(client.input, client.open, client.callbacks, incoming, outgoing)
    const lines = Buffer.concat(received).toString().trimEnd().split("\n")
    assert.equal(lines.shift(), client.input)
    return lines.map((line) => JSON.parse(line))
  } finally {
    incoming.destroy()
    outgoing.destroy()
  }
}

async function scene(t, options) {
  const f = await managedServer(t, options)
  async function connect(mode = "interactive") {
    const app = await localSession(f.home, mode, art)
    t.after(() => app.callbacks.close())
    return app
  }
  const file = join(
    f.home,
    "Library",
    "Application Support",
    "Codevisor Blood",
    "composer-drafts.json"
  )
  return { ...f, connect, file }
}

describe("Mac draft transport", { skip: process.platform === "win32" }, () => {
  test("only verified chat opens issue a local editor key and no prompt enters navigation or a server write", async (t) => {
    const { connect, file, requests } = await scene(t)
    const app = await connect()
    const [blank, denied, chat, loaded] = await exchange(
      app,
      frame(),
      frame(sessionId),
      sessionId,
      frame(sessionId)
    )
    assert.equal(JSON.parse(app.input).navigation.draft_storage, true)
    assert.deepEqual(denied, rejected)
    assert.equal(chat.ok, true)
    for (const item of [blank, loaded]) {
      assert.equal(item.ok, true)
      assert.equal(item.draft_text, "")
      assert.ok(item.key)
    }
    assert.notEqual(loaded.key, blank.key)
    assert.equal(existsSync(file), false)
    const text = "Explore the hillside 🌿\nKeep this line  "
    const before = requests.length
    const [newWrite, chatWrite] = await exchange(
      app,
      frame("", blank.key, "First idea"),
      frame(sessionId, loaded.key, text)
    )
    assert.deepEqual(newWrite, { route, ok: true, key: blank.key })
    assert.deepEqual(chatWrite, { route, ok: true, key: loaded.key })
    assert.equal(requests.length, before)
    const raw = readFileSync(file, "utf8")
    assert.ok(!raw.includes(sessionId) && !raw.includes(loaded.key))
    const again = await connect()
    assert.ok(!again.input.includes("First idea") && !again.input.includes("Explore the hillside"))
    const [fresh, opened, restored] = await exchange(again, frame(), sessionId, frame(sessionId))
    assert.equal(fresh.draft_text, "First idea")
    assert.ok(!JSON.stringify(opened).includes("Explore the hillside"))
    assert.equal(restored.draft_text, text)
    assert.notEqual(restored.key, loaded.key)
    const [wrong, cleared] = await exchange(
      again,
      frame(sessionId, loaded.key, "late"),
      frame(sessionId, restored.key, "")
    )
    assert.deepEqual(wrong, rejected)
    assert.deepEqual(cleared, { route, ok: true, key: restored.key })
    const [newest, , removed] = await exchange(
      await connect(),
      frame(),
      sessionId,
      frame(sessionId)
    )
    assert.equal(newest.draft_text, "First idea")
    assert.equal(removed.draft_text, "")
    assert.ok(requests.every((x) => x.startsWith("GET ")))
  })

  test("read-only sessions cannot recover or replace a local draft, even with the issuing key", async (t) => {
    const { connect, file } = await scene(t)
    const writer = await connect()
    const [blank] = await exchange(writer, frame())
    assert.equal(writer.callbacks.draft(frame("", blank.key, "Do not display")).ok, true)
    const saved = readFileSync(file)
    const app = await connect("read-only")
    assert.equal(JSON.parse(app.input).navigation.draft_storage, undefined)
    assert.equal(app.callbacks.draft, undefined)
    const [load, save, , follow] = await exchange(
      app,
      frame(),
      frame("", blank.key, ""),
      sessionId,
      frame(sessionId)
    )
    assert.deepEqual([load, save, follow], [rejected, rejected, rejected])
    assert.deepEqual(readFileSync(file), saved)
  })

  test("an old window cannot supersede a newer draft even after polling the conversation again", async (t) => {
    const { connect } = await scene(t)
    const one = await connect()
    const two = await connect()
    const [, a] = await exchange(one, sessionId, frame(sessionId))
    const [, b] = await exchange(two, sessionId, frame(sessionId))
    const [first] = await exchange(one, frame(sessionId, a.key, "fresh"))
    assert.equal(first.ok, true)
    const [, same, late] = await exchange(
      two,
      sessionId,
      frame(sessionId),
      frame(sessionId, b.key, "stale")
    )
    assert.deepEqual(same, b)
    assert.deepEqual(late, rejected)
    const [, latest] = await exchange(await connect(), sessionId, frame(sessionId))
    assert.equal(latest.draft_text, "fresh")
  })

  test("draft frames require their original route, scope, shape and one matching key", async (t) => {
    const { connect, file } = await scene(t)
    const app = await connect()
    const [blank, , loaded] = await exchange(app, frame(), sessionId, frame(sessionId))
    for (const bad of [
      "@draft:null",
      "@draft:{",
      "@draft:[]",
      frame("archive:" + sessionId),
      frame(sessionId, "", "injected"),
      frame("", loaded.key, "private"),
      frame(sessionId, blank.key, "private"),
      frame(sessionId, loaded.key, "private", "some-token"),
      frame("", blank.key, "x".repeat(65537)),
      frame("", blank.key, "private").replace("}", ',"extra":false}')
    ]) {
      assert.deepEqual(app.callbacks.draft(bad), rejected)
    }
    assert.equal(existsSync(file), false)
  })

  test("a replaced pane cannot accept a late draft for a different creation identity", async (t) => {
    const { home } = await scene(t)
    const { expected } = chatFixture()
    const routes = new Map([[expected.id, expected]])
    const service = draftService(
      (name) => localProfile(home, name),
      { id: "local", machineId: "mac" },
      routes,
      {}
    )
    const open = service.conversations(async (id) => ({ route: id, ok: true }))
    await open(expected.id)
    const first = service.request(frame(expected.id))
    assert.ok(first.key)
    routes.set(expected.id, { ...expected, createdAt: "new-session" })
    assert.deepEqual(service.request(frame(expected.id, first.key, "wrong")), rejected)
    await open(expected.id)
    const second = service.request(frame(expected.id))
    assert.ok(second.key)
    assert.notEqual(first.key, second.key)
    assert.deepEqual(service.request(frame(expected.id, first.key, "wrong")), rejected)
  })

  test("a bot draft follows its verified home across launches but refuses another scope or thread", async (t) => {
    const sample = botSetup()
    const f = await scene(t, { routes: sample.routes })
    sample.register(f.pages)
    const app = await f.connect()
    const chat = "bot:fern"
    await app.open("@bots")
    const home = await app.open(chat)
    assert.ok(home.bot_scope)
    const send = (key, text, scope = home.bot_scope) =>
      app.callbacks.draft(frame(chat, key, text, scope))
    const saved = send("", "")
    assert.ok(saved.key)
    assert.deepEqual(send(saved.key, "wrong", "other"), rejected)
    assert.deepEqual(
      app.callbacks.draft(frame("bot:fern:thread", saved.key, "wrong", home.bot_scope)),
      rejected
    )
    await app.open("@bots")
    assert.equal((await app.open(chat)).bot_scope, home.bot_scope)
    assert.equal(send(saved.key, "Map project").ok, true)
    const again = await f.connect()
    await again.open("@bots")
    const fresh = await again.open(chat)
    assert.notEqual(fresh.bot_scope, home.bot_scope)
    assert.deepEqual(again.callbacks.draft(frame(chat, "", "", home.bot_scope)), rejected)
    assert.equal(
      again.callbacks.draft(frame(chat, "", "", fresh.bot_scope)).draft_text,
      "Map project"
    )
  })
})
