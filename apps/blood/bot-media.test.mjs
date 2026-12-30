import assert from "node:assert/strict"
import { test } from "node:test"

import { botRows } from "./bot-history.mjs"
import { BotMedia } from "./bot-media.mjs"
import { earlierBotPage, latestBotPage } from "./bot-pages.mjs"
import { attachments } from "./prompt-fixture.mjs"

const createdAt = "2026-10-18T09:00:01.000Z"
const owner = Object.freeze({
  id: "fern",
  session: "fern-chat",
  server: "local",
  machine: "mac",
  project: "fern-project",
  workspace: "fern-home",
  botCreated: createdAt,
  projectCreated: createdAt,
  workspaceCreated: createdAt,
  sessionCreated: createdAt,
  state: "active",
  archivedAt: ""
})
const [image, notes] = attachments
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const movie = { ...notes, name: "Sunset.mov", mimeType: "video/quicktime", sizeBytes: 820 }
const visible = async () => true

function message(sequence, fields = {}) {
  return {
    id: "delivered-" + sequence,
    sequence,
    sessionId: owner.session,
    sender: "bot",
    createdAt,
    text: "Ready",
    attachments: [image],
    ...fields
  }
}

function page(messages, fields = {}) {
  return { messages, working: false, hasMore: false, ...fields }
}

function history(
  messages,
  { home = owner, events = [], more = false, previous, scope = "scope" } = {}
) {
  const input = page(messages, { hasMore: more })
  return latestBotPage(home, botRows(home, input), input, events, { bot_scope: scope }, previous)
}

function offer(media, messages, check = visible, options) {
  const view = history(messages, options)
  media.offer(options?.home ?? owner, view, check)
  return view.reply.lines.flatMap((line) => line.files ?? [])
}

function revoked(media, key, handle) {
  assert.equal(media.lookup(key), undefined)
  assert.throws(handle.requireCurrent, /unavailable/i)
}

test("only delivered user and bot files gain opaque actions without modifying sources or cached labels", () => {
  const user = message(2, { sender: "user", text: "", attachments })
  const bot = message(5, {
    text: "Done ![picture](https://attachments.codevisor.invalid/" + image.fileId + ")",
    attachments: [image, movie]
  })
  const notice = message(6, { sender: "notice" })
  const events = [{ at: 0, message: "event:hello:1", marker: "created" }]
  const view = history([notice, bot, user], { events })
  const { lines } = view.reply
  const original = structuredClone(view)
  const media = new BotMedia(assert.fail)
  media.offer(owner, view, assert.fail)

  assert.deepEqual(view.rows, original.rows)
  assert.deepEqual({ ...view.reply, lines }, original.reply)
  assert.equal(view.reply.lines[0], lines[0])
  assert.equal(view.reply.lines[3], lines[3])
  const [, prompt, answer] = view.reply.lines
  const [photo, document] = prompt.files
  const [picture, clip] = answer.files
  const keys = [photo.preview, document.transfer, picture.preview, clip.preview]
  for (const key of keys) assert.match(key, uuid)
  assert.equal(new Set(keys).size, 4)
  assert.deepEqual(photo, { id: "file-0", name: image.name, image: true, preview: photo.preview })
  assert.deepEqual(picture, { ...photo, preview: picture.preview })
  assert.deepEqual(document, {
    id: "file-1",
    name: notes.name,
    image: false,
    transfer: document.transfer,
    quick_look: true
  })
  assert.deepEqual(clip, {
    id: "file-1",
    name: movie.name,
    image: false,
    preview: clip.preview,
    video_size: movie.sizeBytes,
    video_format: 2,
    transfer: clip.preview
  })

  for (const [index, ref] of [image, notes, image, movie].entries()) {
    assert.ok(!JSON.stringify(view.reply).includes(ref.fileId))
    assert.equal(media.lookup(ref.fileId), undefined)
    const handle = media.lookup(keys[index])
    assert.deepEqual(handle.identity, ref)
    assert.ok(Object.isFrozen(handle.identity))
    assert.notEqual(handle.identity, ref)
  }
  assert.equal(media.lookup("file-0"), undefined)
  assert.deepEqual(offer(media, [user, bot], assert.fail), [...prompt.files, ...answer.files])
})

function fileId(index) {
  return "780229ea-dfc9-42cc-bbb4-" + String(index).padStart(12, "0")
}

test("unsupported, private and redacted names stay inert alongside supported files", () => {
  const media = new BotMedia(assert.fail)
  const refs = [
    { ...image, name: "vector.svg", mimeType: "image/svg+xml" },
    { ...notes, name: "export.pdf" },
    { ...image, path: "/private/art.png" },
    { ...image, name: ".hidden.png" },
    { ...notes, name: "run.sh", mimeType: "application/octet-stream" },
    { ...notes, name: fileId(5) + ".txt" },
    { ...movie, sizeBytes: 500 * 1024 * 1024 + 1 },
    { ...image, sizeBytes: 0 },
    { ...image, sizeBytes: 32 * 1024 * 1024 + 1 },
    { ...notes, name: "Résumé.zip", mimeType: "application/zip" }
  ].map((ref, i) => ({ ...ref, fileId: fileId(i) }))
  for (const sender of ["user", "bot"]) {
    const files = offer(media, [message(1, { sender, attachments: refs })])
    for (const [index, file] of files.slice(0, -1).entries()) {
      const name = index === 5 ? "….txt" : refs[index].name
      assert.deepEqual(file, { id: "file-" + index, name, image: false })
    }
    const saved = files.at(-1)
    assert.match(saved.transfer, uuid)
    assert.equal(saved.quick_look, undefined)
    assert.equal(saved.preview, undefined)
  }
})

test("bot images can have generated IDs, user uploads require canonical file IDs", () => {
  const media = new BotMedia(assert.fail)
  const generated = { ...image, fileId: "generated-" + "f".repeat(64), sizeBytes: 32 * 1024 * 1024 }
  const [user, bot] = offer(media, [
    message(1, { sender: "user", attachments: [generated] }),
    message(2, { attachments: [generated] })
  ])
  assert.equal(user.preview, undefined)
  assert.match(bot.preview, uuid)
  assert.deepEqual(media.lookup(bot.preview).identity, generated)
  assert.equal(media.lookup(bot.preview, true), undefined)
})

test("upload rules run on raw references before copying the private identity", () => {
  const media = new BotMedia(assert.fail)
  const extra = Object.defineProperty({ ...notes }, "location", { value: "private" })
  const [photo, unsupported] = offer(media, [message(1, { attachments: [image, extra] })])
  assert.match(photo.preview, uuid)
  assert.equal(unsupported.transfer, undefined)
  assert.equal(unsupported.name, notes.name)
})

test("paging retains the same handles, uses the latest owner check and rereads the exact sequence each time", async () => {
  const calls = []
  const current = message(42, { sender: "user", attachments })
  const prior = message(13, { sender: "bot", attachments: [notes] })
  const earlierPath = "sessions/fern-chat/conversation?limit=1&before=14"
  const media = new BotMedia(async (path) => {
    calls.push(path)
    if (path === earlierPath) return page([structuredClone(prior)])
    return page([structuredClone(current)], { hasMore: true, working: true })
  })
  const initial = history([current], { more: true })
  media.offer(owner, initial, assert.fail)
  const { preview } = initial.reply.lines[0].files[0]
  const handle = media.lookup(preview)
  const earlier = await earlierBotPage(owner, initial, async () => page([prior]))
  media.offer(owner, earlier, assert.fail)
  const { transfer } = earlier.reply.lines[0].files[0]
  assert.match(transfer, uuid)
  assert.equal(earlier.reply.lines[1].files[0].preview, preview)
  const recent = history([current, message(44)], { previous: earlier, more: true })
  media.offer({ ...owner }, recent, async () => {
    calls.push("visible")
  })
  assert.equal(recent.reply.lines[0].files[0].transfer, transfer)
  assert.equal(recent.reply.lines[1].files[0].preview, preview)
  assert.deepEqual(calls, [])

  await handle.verify()
  await handle.verify()
  const path = "sessions/fern-chat/conversation?limit=1&before=43"
  assert.deepEqual(calls, ["visible", path, "visible", "visible", path, "visible"])
  await media.lookup(transfer).verify()
  assert.deepEqual(calls.slice(6), ["visible", earlierPath, "visible"])
})

test("one mismatched conversation read revokes every file of the original message", async () => {
  const text = "x".repeat(9000)
  const sent = message(12, { text, attachments })
  const changed = (fields) => page([{ ...sent, ...fields }])
  for (const response of [
    page([]),
    page([sent, message(13)]),
    { ...page([sent]), workspaceId: "foreign" },
    { ...page([sent]), threadId: "other" },
    { ...page([sent]), working: undefined },
    changed({ sender: "user" }),
    changed({ sessionId: "other" }),
    changed({ botId: "foreign" }),
    changed({ sequence: 11 }),
    changed({ id: sent.id.toUpperCase() }),
    changed({ createdAt: "2026-10-18T09:00:02.000Z" }),
    changed({ text: text + "!" }),
    changed({ attachments: attachments.toReversed() }),
    changed({ attachments: [image] }),
    changed({ attachments: [{ ...image, fileId: fileId(5) }, notes] }),
    changed({ attachments: [{ ...image, name: "other.png" }, notes] }),
    changed({ attachments: [{ ...image, mimeType: "image/webp" }, notes] }),
    changed({ attachments: [{ ...image, sizeBytes: 33 }, notes] }),
    changed({ attachments: [{ ...image, kind: "file" }, notes] }),
    changed({ attachments: [image, { ...notes, path: "secret" }] })
  ]) {
    const media = new BotMedia(async () => response)
    const [photo, document] = offer(media, [sent])
    const handle = media.lookup(photo.preview)
    await assert.rejects(handle.verify(), /unavailable/i)
    revoked(media, photo.preview, handle)
    assert.equal(media.lookup(document.transfer), undefined)
  }
})

test("changing a source in place never changes what a previously issued token authorizes", async () => {
  const original = message(1, { attachments: [{ ...image }] })
  const media = new BotMedia(async () => page([original]))
  const [file] = offer(media, [original])
  const handle = media.lookup(file.preview)
  await handle.verify()
  original.attachments[0].name = "Other.png"
  assert.deepEqual(handle.identity, image)
  await assert.rejects(handle.verify(), /unavailable/i)
  revoked(media, file.preview, handle)
})

test("a reused message or file ID cannot carry a token into another position, source, scope or owner", () => {
  const media = new BotMedia(assert.fail)
  const sent = message(4, { attachments })
  for (const [replacement, options] of [
    [{ ...sent, id: "new" }],
    [{ ...sent, sequence: 8 }],
    [{ ...sent, sender: "user" }],
    [{ ...sent, text: "Ready " }],
    [{ ...sent, attachments: attachments.toReversed() }],
    [{ ...sent, attachments: [image, { ...notes, sizeBytes: 20 }] }],
    [sent, { home: { ...owner, machine: "other" } }],
    [sent, { home: { ...owner, sessionCreated: "later" } }],
    [sent, { scope: "new-scope" }]
  ]) {
    const [photo] = offer(media, [sent])
    const handle = media.lookup(photo.preview)
    const next = offer(media, [replacement], visible, options).find((file) => file.image)
    assert.match(next.preview, uuid)
    assert.notEqual(next.preview, photo.preview)
    revoked(media, photo.preview, handle)
  }
})

test("inactive, ambiguous and unbound pages retire earlier offers and cannot issue new tokens", () => {
  const media = new BotMedia(assert.fail)
  for (const change of [
    (view) => {
      view.reply.archived = true
    },
    (view) => {
      view.reply.ok = false
    },
    (view) => {
      view.reply.route += ":thread"
    },
    (view) => {
      view.reply.bot_scope = ""
    },
    (view) => {
      view.reply.lines[0].bot_sequence++
    },
    (view) => {
      view.reply.lines[0].user = true
    },
    (view) => {
      view.reply.lines[0].streaming = true
    },
    (view) => {
      view.reply.lines[0].files[0].name = "different.png"
    },
    (view) => {
      view.rows[0].source.sessionId = "foreign"
    },
    (view) => {
      view.rows[0].source = undefined
    },
    (view) => {
      view.reply.lines.push(view.reply.lines[0])
    }
  ]) {
    const [file] = offer(media, [message(3)])
    const handle = media.lookup(file.preview)
    const view = history([message(3)])
    change(view)
    media.offer(owner, view, visible)
    assert.equal(view.reply.lines[0].files[0].preview, undefined)
    revoked(media, file.preview, handle)
  }
  const archived = history([message(3)])
  const before = structuredClone(archived)
  media.offer({ ...owner, state: "archived" }, archived, visible)
  assert.deepEqual(archived, before)
  const [overflow] = offer(media, [message(Number.MAX_SAFE_INTEGER)])
  assert.equal(overflow.preview, undefined)
})

function pausedRead() {
  const started = Promise.withResolvers()
  const read = Promise.withResolvers()
  const media = new BotMedia(() => {
    started.resolve()
    return read.promise
  })
  return { media, started: started.promise, finish: read.resolve }
}

test("clearing while the read is pending revokes old lookups without disturbing the next offer", async () => {
  const { media, started, finish } = pausedRead()
  const [file] = offer(media, [message(3)])
  const handle = media.lookup(file.preview)
  const pending = handle.verify()
  await started
  media.clear()
  revoked(media, file.preview, handle)
  const [next] = offer(media, [message(3)])
  assert.notEqual(file.preview, next.preview)
  finish(page([message(3)]))
  await assert.rejects(pending, /unavailable/i)
  await assert.rejects(handle.verify(), /unavailable/i)
  assert.deepEqual(media.lookup(next.preview).identity, image)
})

test("a failed ownership check stops the read or withholds its result", async () => {
  for (const failAt of [1, 2]) {
    let reads = 0
    const media = new BotMedia(async () => {
      reads++
      return page([message(3)])
    })
    let checks = 0
    const [file] = offer(media, [message(3)], async () => {
      if (++checks !== failAt) return true
      if (failAt === 1) throw new Error("Closed")
      return false
    })
    const handle = media.lookup(file.preview)
    await assert.rejects(handle.verify(), /unavailable/i)
    assert.equal(reads, failAt - 1)
    revoked(media, file.preview, handle)
  }
})

test("an unavailable conversation retires that message without revealing request details", async () => {
  const media = new BotMedia(async () => {
    throw new Error("Missing " + owner.session)
  })
  const [photo, other] = offer(media, [message(1), message(2)])
  const handle = media.lookup(photo.preview)
  await assert.rejects(handle.verify(), { message: "Bot attachment unavailable" })
  revoked(media, photo.preview, handle)
  assert.deepEqual(media.lookup(other.preview).identity, image)
})

test("a late failure from a superseded owner check cannot revoke a refreshed page", async () => {
  const started = Promise.withResolvers()
  const permission = Promise.withResolvers()
  const media = new BotMedia(async () => page([message(3)]))
  const [photo] = offer(media, [message(3)], () => {
    started.resolve()
    return permission.promise
  })
  const pending = media.lookup(photo.preview).verify()
  await started.promise
  const [current] = offer(media, [message(3)])
  permission.reject(new Error("Superseded"))
  await assert.rejects(pending, /unavailable/i)
  assert.equal(current.preview, photo.preview)
  await media.lookup(current.preview).verify()
})

test("an overlapping refresh checks the new owner after the read and a dropped row cannot return with its old key", async () => {
  const { media, started, finish } = pausedRead()
  const checks = []
  const [file] = offer(media, [message(1)], async () => checks.push("first"))
  const handle = media.lookup(file.preview)
  const pending = handle.verify()
  await started
  const fresh = [message(1), message(2)]
  offer(media, fresh, async () => checks.push("second"))
  finish(page([message(1)]))
  await pending
  assert.deepEqual(checks, ["first", "second"])

  offer(media, [message(2)])
  revoked(media, file.preview, handle)
  const [next] = offer(media, fresh)
  assert.match(next.preview, uuid)
  assert.notEqual(next.preview, file.preview)
})

test("thumbnails share preview keys and track the newest eight images separately from originals", () => {
  const media = new BotMedia(assert.fail)
  const fourthMiB = { ...image, fileId: fileId(3), sizeBytes: 4 * 1024 * 1024 }
  const pair = message(1, { attachments: [image, fourthMiB, movie] })
  const tail = Array.from({ length: 7 }, (_, i) => message(i + 2, { sender: "user" }))
  const [old, edge, clip] = offer(media, [pair, ...tail])
  assert.equal(media.lookup(old.preview, true), undefined)
  assert.equal(media.lookup(clip.preview, true), undefined)
  assert.deepEqual(media.lookup(old.preview).identity, image)
  const thumb = media.lookup(edge.preview, true)
  assert.equal(thumb.identity.fileId, fileId(3))

  offer(media, [pair, ...tail, message(10)])
  assert.throws(thumb.requireCurrent, /unavailable/i)
  assert.equal(media.lookup(edge.preview, true), undefined)
  assert.equal(media.lookup(edge.preview).identity.fileId, fileId(3))
})

test("the wire budget includes escaped UTF-8, metadata and the newline and favors newer photos", () => {
  const media = new BotMedia(assert.fail)
  const view = history([message(3), message(7)])
  const limit = 2 ** 20
  const bytes = () => Buffer.byteLength(JSON.stringify(view.reply)) + 1
  view.reply.art = '月"'.repeat(100)
  const photoGrowth = 54
  view.reply.art += "a".repeat(limit - bytes() - photoGrowth - 1)
  media.offer(owner, view, visible)
  assert.equal(bytes(), limit - 1)
  assert.equal(view.reply.lines[0].files[0].preview, undefined)
  const { preview } = view.reply.lines[1].files[0]
  assert.match(preview, uuid)
  assert.equal(view.reply.lines.length, 2)

  view.reply.art += "!"
  media.offer(owner, view, visible)
  assert.ok(bytes() < limit)
  assert.equal(view.reply.lines[1].files[0].preview, undefined)
  assert.equal(media.lookup(preview), undefined)
})
