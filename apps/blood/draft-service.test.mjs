import assert from "node:assert/strict"
import fs, { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { PassThrough, Readable } from "node:stream"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"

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
function frame(chat = "", key = "", text = "", scope = "", files, discard_missing) {
  return route + ":" + JSON.stringify({ chat, key, text, scope, files, discard_missing })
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
    assert.equal((await writer.callbacks.draft(frame("", blank.key, "Do not display"))).ok, true)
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
      assert.deepEqual(await app.callbacks.draft(bad), rejected)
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
    const first = await service.request(frame(expected.id))
    assert.ok(first.key)
    routes.set(expected.id, { ...expected, createdAt: "new-session" })
    assert.deepEqual(await service.request(frame(expected.id, first.key, "wrong")), rejected)
    await open(expected.id)
    const second = await service.request(frame(expected.id))
    assert.ok(second.key)
    assert.notEqual(first.key, second.key)
    assert.deepEqual(await service.request(frame(expected.id, first.key, "wrong")), rejected)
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
    const saved = await send("", "")
    assert.ok(saved.key)
    assert.deepEqual(await send(saved.key, "wrong", "other"), rejected)
    assert.deepEqual(
      await app.callbacks.draft(frame("bot:fern:thread", saved.key, "wrong", home.bot_scope)),
      rejected
    )
    await app.open("@bots")
    assert.equal((await app.open(chat)).bot_scope, home.bot_scope)
    assert.equal((await send(saved.key, "Map project")).ok, true)
    const again = await f.connect()
    await again.open("@bots")
    const fresh = await again.open(chat)
    assert.notEqual(fresh.bot_scope, home.bot_scope)
    assert.deepEqual(await again.callbacks.draft(frame(chat, "", "", home.bot_scope)), rejected)
    assert.equal(
      (await again.callbacks.draft(frame(chat, "", "", fresh.bot_scope))).draft_text,
      "Map project"
    )
  })
})

async function edit(t) {
  const f = await scene(t)
  const app = await f.connect()
  const draft = await app.callbacks.draft(frame())
  const folder = join(dirname(f.file), "Draft Attachments")
  const blobs = () => readdirSync(folder).toSorted()
  const write = (text, files) => app.callbacks.draft(frame("", draft.key, text, "", files))
  const path = join(f.root, "trail.txt")
  writeFileSync(path, "Before")
  const item = await app.callbacks.files.stage(path)
  return { ...f, app, item, write, path, folder, blobs }
}

describe("Mac draft file recovery", { skip: process.platform === "win32" }, () => {
  const icon = fileURLToPath(new URL("../www/public/codevisor-icon.png", import.meta.url))

  test("closing with a selection keeps an independent private copy and issues a fresh handle on restart", async (t) => {
    const { app, item, write, path, blobs, connect, requests, file } = await edit(t)
    assert.equal((await write("See the map", [item.id])).ok, true)
    const original = blobs()
    assert.equal(original.length, 1)
    const profile = readFileSync(file, "utf8")
    assert.ok(!profile.includes(item.id) && !profile.includes(path))
    writeFileSync(path, "After")
    assert.equal((await write("See the updated map", [item.id])).ok, true)
    assert.deepEqual(blobs(), original)
    await app.callbacks.close()
    const readonly = await connect("read-only")
    assert.deepEqual(await exchange(readonly, frame()), [rejected])
    assert.deepEqual(blobs(), original)
    const fresh = await connect()
    const [loaded] = await exchange(fresh, frame())
    assert.equal(loaded.draft_text, "See the updated map")
    assert.equal(loaded.draft_missing, undefined)
    const [restored] = loaded.draft_assets
    assert.deepEqual(restored, { name: item.name, id: restored.id })
    assert.notEqual(restored.id, item.id)
    assert.deepEqual(await exchange(fresh, frame()), [loaded])
    const first = fresh.callbacks.files.draft(restored.id)
    assert.equal(first.sizeBytes, 6)
    const [cleared] = await exchange(fresh, frame("", loaded.key, "", "", []))
    assert.equal(cleared.ok, true)
    assert.deepEqual(blobs(), [])
    assert.ok(fresh.callbacks.files.valid([restored.id]))
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {})
    assert.equal(readFileSync(path, "utf8"), "After")
    assert.ok(requests.every((request) => request.startsWith("GET ")))
  })

  test("ten images and a fully escaped draft fit in one private reply", async (t) => {
    const { app, write, connect } = await edit(t)
    const ids = []
    for (let i = 0; i < 10; i++) ids.push((await app.callbacks.files.stage(icon)).id)
    const text = "\u0001".repeat(65536)
    assert.equal((await write(text, ids)).ok, true)
    const fresh = await connect()
    const [loaded] = await exchange(fresh, frame())
    assert.equal(loaded.ok, true)
    assert.equal(loaded.draft_text, text)
    assert.equal(loaded.draft_assets.length, 10)
    assert.equal(loaded.draft_missing, undefined)
    for (const file of loaded.draft_assets) {
      assert.ok(file.width > 0 && file.width <= 96 && file.height > 0 && file.height <= 96)
      assert.equal(Buffer.from(file.rgba, "base64").length, file.width * file.height * 4)
      assert.deepEqual(await fresh.callbacks.files.original(file.id), readFileSync(icon))
    }
    assert.ok(Buffer.byteLength(JSON.stringify(loaded)) + 1 < 1048576)
  })

  test("a stale change rolls back only its new blobs and never modifies the winner", async (t) => {
    const { app, item, write, connect, blobs } = await edit(t)
    const other = await connect()
    const before = await other.callbacks.draft(frame())
    assert.equal((await write("Winner", [item.id])).ok, true)
    const retained = blobs()
    const later = await other.callbacks.files.stage(icon)
    const denied = await other.callbacks.draft(frame("", before.key, "Stale", "", [later.id]))
    assert.deepEqual(denied, rejected)
    assert.deepEqual(blobs(), retained)
    assert.equal((await app.callbacks.draft(frame())).draft_text, "Winner")
  })

  test("reordering cards reuses the same blobs, and removing one leaves the rest untouched", async (t) => {
    const { app, item, write, connect, blobs } = await edit(t)
    const image = await app.callbacks.files.stage(icon)
    assert.equal((await write("", [item.id, image.id])).ok, true)
    const first = blobs()
    assert.equal((await write("", [image.id, item.id])).ok, true)
    assert.deepEqual(blobs(), first)
    const [loaded] = await exchange(await connect(), frame())
    assert.deepEqual(
      loaded.draft_assets.map((x) => x.name),
      [image.name, item.name]
    )
    assert.equal((await write("", [image.id])).ok, true)
    assert.equal(blobs().length, 1)
    assert.ok(first.includes(blobs()[0]))
    assert.equal((await write("", [])).ok, true)
    assert.deepEqual(blobs(), [])
  })

  test("missing or tampered files are disclosed without losing other cards or exposing saved locations", async (t) => {
    const { app, item, write, connect, folder, blobs } = await edit(t)
    assert.equal((await write("", [item.id])).ok, true)
    const damaged = join(folder, blobs()[0])
    const image = await app.callbacks.files.stage(icon)
    assert.equal((await write("Please check both", [item.id, image.id])).ok, true)
    writeFileSync(damaged, "changed")
    const next = await connect()
    const [partial] = await exchange(next, frame())
    assert.deepEqual(partial.draft_missing, [item.name])
    assert.equal(partial.draft_text, "Please check both")
    assert.deepEqual(
      partial.draft_assets.map((x) => x.name),
      [image.name]
    )
    assert.ok(!JSON.stringify(partial).includes(folder))
    assert.deepEqual(await next.callbacks.draft(frame("", partial.key)), rejected)
    assert.deepEqual(await next.callbacks.draft(frame()), partial)
    assert.equal((await next.callbacks.draft(frame("", partial.key, "", "", [], true))).ok, true)
    assert.equal(readFileSync(damaged, "utf8"), "changed")
    assert.equal(blobs().length, 1)
  })

  test("only currently staged selection handles may be persisted", async (t) => {
    const { app, item, write, path, file } = await edit(t)
    for (const files of [
      [path],
      [item.id, item.id],
      Array(11).fill(item.id),
      ["wrong"],
      [null],
      {},
      null
    ])
      assert.deepEqual(await write("draft", files), rejected)
    await app.callbacks.files.release(item.id)
    assert.deepEqual(await write("draft", [item.id]), rejected)
    assert.equal(existsSync(file), false)
  })

  test("discarding missing files is only available after a partial load", async (t) => {
    const { app, item, write, blobs, connect } = await edit(t)
    const empty = await app.callbacks.draft(frame())
    assert.deepEqual(await app.callbacks.draft(frame("", empty.key, "", "", [], true)), rejected)
    assert.equal((await write("See the map", [item.id])).ok, true)
    const fresh = await connect()
    const load = await fresh.callbacks.draft(frame())
    for (const flag of [true, 1, "yes", null]) {
      assert.deepEqual(await fresh.callbacks.draft(frame("", load.key, "", "", [], flag)), rejected)
    }
    assert.equal(blobs().length, 1)
  })

  test("a dotfiles checkout still permits interactive use and text-only drafts", async (t) => {
    const { home, root, connect } = await scene(t)
    writeFileSync(join(home, ".git"), "synthetic")
    const next = await connect()
    const [empty] = await exchange(next, frame())
    assert.ok(empty.key)
    const source = join(root, "Notes.txt")
    writeFileSync(source, "User notes")
    const asset = await next.callbacks.files.stage(source)
    assert.deepEqual(
      await next.callbacks.draft(frame("", empty.key, "Test", "", [asset.id])),
      rejected
    )
    assert.equal((await next.callbacks.draft(frame("", empty.key, "Test"))).ok, true)
    assert.equal((await next.callbacks.draft(frame())).draft_text, "Test")
    assert.equal(readFileSync(source, "utf8"), "User notes")
  })

  test("adding a second file rechecks the existing copy after staging and rolls back the new copy on loss", async (t) => {
    const { app, item, write, blobs, folder, connect } = await edit(t)
    assert.equal((await write("First", [item.id])).ok, true)
    const stored = join(folder, blobs()[0])
    const image = await app.callbacks.files.stage(icon)
    const original = app.callbacks.files.draft.bind(app.callbacks.files)
    t.mock.method(app.callbacks.files, "draft", (id) => {
      const source = original(id)
      return {
        ...source,
        writeTo: async (file) => {
          await source.writeTo(file)
          fs.unlinkSync(stored)
        }
      }
    })
    assert.deepEqual(await write("Second", [item.id, image.id]), rejected)
    assert.deepEqual(blobs(), [])
    const [loaded] = await exchange(await connect(), frame())
    assert.equal(loaded.draft_text, "First")
    assert.deepEqual(loaded.draft_missing, [item.name])
  })

  test("a temporary staging failure can recover without duplicating the other files", async (t) => {
    const { app, item, write, connect } = await edit(t)
    const image = await app.callbacks.files.stage(icon)
    assert.equal((await write("", [image.id, item.id])).ok, true)
    const next = await connect()
    const stage = next.callbacks.files.stageDraft.bind(next.callbacks.files)
    const fail = t.mock.method(next.callbacks.files, "stageDraft", async (meta, file) => {
      if (meta.name === item.name) throw new Error("temporarily full")
      return stage(meta, file)
    })
    const partial = await next.callbacks.draft(frame())
    assert.deepEqual(partial.draft_missing, [item.name])
    fail.mock.restore()
    const complete = await next.callbacks.draft(frame())
    assert.equal(complete.draft_missing, undefined)
    assert.deepEqual(complete.draft_assets[0], partial.draft_assets[0])
    assert.equal(complete.draft_assets[1].name, item.name)
  })

  test("transient deletion failure leaves a verified cleanup entry for the next interactive run", async (t) => {
    const { item, write, blobs, folder, connect, file } = await edit(t)
    assert.equal((await write("Now", [item.id])).ok, true)
    const path = join(folder, blobs()[0])
    const unlink = fs.unlinkSync
    const fail = t.mock.method(fs, "unlinkSync", (name) => {
      if (name === path) throw Object.assign(new Error("Busy"), { code: "EBUSY" })
      return unlink(name)
    })
    assert.equal((await write("", [])).ok, true)
    assert.ok(existsSync(path))
    fail.mock.restore()
    const [hidden] = await exchange(await connect("read-only"), frame())
    assert.deepEqual(hidden, rejected)
    assert.ok(existsSync(path))
    const [loaded] = await exchange(await connect(), frame())
    assert.equal(loaded.draft_text, "")
    assert.equal(existsSync(path), false)
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {})
  })
})
