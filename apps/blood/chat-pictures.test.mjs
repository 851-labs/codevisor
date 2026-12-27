import assert from "node:assert/strict"
import { test } from "node:test"

import { ChatPictures } from "./chat-pictures.mjs"
import { conversation } from "./conversation.mjs"
import { chat } from "./delivery-fixture.mjs"
import { attachments } from "./prompt-fixture.mjs"

const itemId = "d8155103-11b5-4af7-b305-954e65425ec7"
const otherId = "780229ea-dfc9-42cc-bbb4-94336dcf976c"
const bytes = Buffer.from([0, 0xff, 0x80, 10, 0x21])
const image = { ...attachments[0], name: "🌱 + fern.png", sizeBytes: bytes.length }
const maximum = 32 * 1024 * 1024
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/

function response(body = bytes, status = 200) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": image.mimeType,
      "Content-Length": String(image.sizeBytes),
      "Content-Disposition": "inline; filename*=UTF-8''%F0%9F%8C%B1%20%2B%20fern.png"
    }
  })
}

function fixture(overrides = {}) {
  const { expected, detail } = chat()
  const item = { ...detail.items[0], id: itemId, text: "", attachments: [{ ...image }] }
  const page = { session: detail.session, items: [item] }
  const calls = []
  const pictures = new ChatPictures({
    async verify() {
      calls.push("verify")
    },
    async inspect(tab) {
      calls.push({ inspect: tab })
      return page
    },
    async download(id) {
      calls.push({ download: id })
      return response()
    },
    ...overrides
  })

  function offer(tab = expected, data = page) {
    const reply = conversation(tab, data)
    pictures.offer(tab, data, reply)
    return reply
  }

  return { pictures, expected, page, item, calls, offer }
}

function offered(f) {
  const token = f.offer().lines[0].files[0].preview
  assert.match(token, uuid)
  return token
}

async function denied(pictures, token) {
  await assert.rejects(pictures.read(token), (error) => {
    assert.equal(error.constructor, Error)
    assert.equal(error.message, "Image unavailable")
    assert.equal(error.cause, undefined)
    return true
  })
}

test("a displayed file-only prompt gains just an opaque preview on its eligible image", () => {
  const f = fixture()
  Object.assign(f.item.attachments[0], {
    path: "/private/photo",
    url: "https://private.example/attachment",
    bytes: [33],
    preview: "private"
  })
  f.item.attachments.push(attachments[1], { ...image, fileId: otherId, mimeType: "image/svg+xml" })
  const before = structuredClone(f.page)
  const reply = f.offer()
  const { preview } = reply.lines[0].files[0]
  assert.match(preview, uuid)
  assert.notEqual(preview, image.fileId)
  assert.deepEqual(reply.lines, [
    {
      user: true,
      message: itemId,
      text: "",
      seconds: -1,
      files: [
        { id: image.fileId, name: image.name, image: true, preview },
        { id: attachments[1].fileId, name: "notes.txt", image: false },
        { id: otherId, name: image.name, image: true }
      ]
    }
  ])
  assert.deepEqual(f.page, before)
  assert.deepEqual(f.calls, [])
})

test("every read checks the tab and machine and downloads only the offered file ID", async () => {
  const f = fixture()
  const expected = { ...f.expected }
  const token = offered(f)
  f.expected.pane = "replaced"
  const result = await f.pictures.read(token)
  assert.ok(Buffer.isBuffer(result))
  assert.deepEqual(result, bytes)
  assert.deepEqual(f.calls, [
    "verify",
    { inspect: expected },
    "verify",
    { download: image.fileId },
    "verify"
  ])
  f.page.session.isArchived = true
  await denied(f.pictures, token)
  assert.equal(f.calls.filter((call) => call.download).length, 1)
})

test("only four raster MIME types and positive sizes up to 32 MiB qualify", async () => {
  for (const mimeType of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
    const f = fixture({
      async download() {
        const result = response()
        result.headers.set("content-type", mimeType)
        return result
      }
    })
    f.item.attachments[0].mimeType = mimeType
    assert.deepEqual(await f.pictures.read(offered(f)), bytes)
  }

  const f = fixture()
  f.item.attachments[0].sizeBytes = maximum
  offered(f)
  for (const patch of [
    { sizeBytes: maximum + 1 },
    { sizeBytes: 0 },
    { mimeType: "image/avif" },
    { mimeType: "image/PNG" },
    { mimeType: "application/octet-stream" }
  ]) {
    f.item.attachments = [{ ...image, ...patch }]
    assert.equal(f.offer().lines[0].files[0].preview, undefined)
  }
})

test("a preview requires an unambiguous lowercase item UUID and a safe revision", () => {
  for (const patch of [
    { id: undefined },
    { id: "question" },
    { id: itemId.toUpperCase() },
    { revision: undefined },
    { revision: "1" },
    { revision: -1 },
    { revision: 1.5 },
    { revision: Number.MAX_SAFE_INTEGER + 1 }
  ]) {
    const f = fixture()
    Object.assign(f.item, patch)
    assert.equal(f.offer().lines[0].files[0].preview, undefined)
  }
  const f = fixture()
  f.item.revision = 0
  offered(f)
  f.page.items.unshift({ ...f.item, id: itemId.toUpperCase(), origin: "event" })
  assert.equal(f.offer().lines[0].files[0].preview, undefined)
})

test("a refresh preserves unchanged entries and revokes changed or removed ones", async () => {
  const f = fixture()
  f.item.attachments.push({ ...image, fileId: otherId })
  const [first, second] = f.offer().lines[0].files.map((file) => file.preview)
  assert.match(first, uuid)
  assert.match(second, uuid)
  assert.notEqual(first, second)

  f.item.attachments[0].mimeType = "image/jpeg"
  const refreshed = f.offer({ ...f.expected }, structuredClone(f.page))
  const [changed, retained] = refreshed.lines[0].files
  assert.match(changed.preview, uuid)
  assert.notEqual(changed.preview, first)
  assert.equal(retained.preview, second)
  await denied(f.pictures, first)

  f.item.attachments.shift()
  assert.equal(offered(f), second)
  await denied(f.pictures, changed.preview)
  f.item.revision++
  assert.notEqual(offered(f), second)
  await denied(f.pictures, second)
  assert.deepEqual(f.calls, [])
})

test("changing the pane or chat revokes handles even for identical messages", async () => {
  const f = fixture()
  const first = offered(f)
  f.expected.pane = "other-pane"
  const second = offered(f)
  assert.notEqual(first, second)
  f.expected.id = "other-chat"
  f.page.session.id = f.expected.id
  f.item.sessionId = f.expected.id
  const third = offered(f)
  assert.notEqual(second, third)
  f.offer(f.expected, { ...f.page, items: [] })
  const restored = offered(f)
  assert.notEqual(restored, third)
  for (const token of [first, second, third, undefined, null, [restored], image.fileId, "../file"])
    await denied(f.pictures, token)
  assert.deepEqual(f.calls, [])
})

async function rejectsBeforeDownload(change) {
  const f = fixture()
  const token = offered(f)
  change(f)
  await denied(f.pictures, token)
  assert.equal(
    f.calls.some((call) => call.download),
    false
  )
}

test("revalidation rejects changed sessions, changed items, and hidden duplicates", async () => {
  for (const key of ["id", "serverId", "projectId", "workspaceId", "createdAt"])
    await rejectsBeforeDownload(({ page }) => {
      page.session[key] = "replaced"
    })
  for (const id of [itemId, itemId.toUpperCase()])
    await rejectsBeforeDownload(({ page, item }) => {
      page.items.push({ ...item, id, role: "assistant", isGenerating: true })
    })
  for (const patch of [
    { id: itemId.toUpperCase() },
    { id: otherId },
    { sessionId: "foreign" },
    { revision: 2 },
    { revision: "1" },
    { role: "assistant", text: "answer" },
    { origin: "fork" },
    { attribution: {} },
    { isGenerating: true },
    { text: "<codevisor-quote>" }
  ])
    await rejectsBeforeDownload(({ item }) => Object.assign(item, patch))
})

test("the raw item must still be on the displayed page with its original attachment", async () => {
  await rejectsBeforeDownload(({ page, item }) => {
    const hidden = { ...item, id: otherId, isGenerating: true }
    page.items.push(...Array.from({ length: 32 }, () => ({ ...hidden })))
  })
  await rejectsBeforeDownload(({ item }) => item.attachments.push({ ...image }))
  for (const patch of [
    { fileId: otherId },
    { fileId: image.fileId.toUpperCase() },
    { name: "replaced.png" },
    { mimeType: "image/gif" },
    { sizeBytes: 6 },
    { kind: "file" }
  ])
    await rejectsBeforeDownload(({ item }) => Object.assign(item.attachments[0], patch))
})

test("the same file on another prompt cannot stand in for a hidden item", async () => {
  const f = fixture()
  f.item.messageId = otherId
  f.page.items.push({ ...f.item, id: otherId, messageId: itemId })
  const [first, second] = f.offer().lines.map((line) => line.files[0].preview)
  assert.match(first, uuid)
  assert.notEqual(first, second)
  f.item.origin = "event"
  await denied(f.pictures, first)
  assert.deepEqual(await f.pictures.read(second), bytes)
})

async function rejectedResponse(result) {
  const requests = []
  const f = fixture({
    async download(id) {
      requests.push(id)
      return result
    }
  })
  await denied(f.pictures, offered(f))
  assert.deepEqual(requests, [image.fileId])
}

test("only a full, unredirected response with matching original metadata can be read", async () => {
  for (const status of [201, 206, 302, 404]) await rejectedResponse(response(bytes, status))
  const redirected = Object.defineProperty(response(), "redirected", { value: true })
  await rejectedResponse(redirected)
  await rejectedResponse(response(null))
  for (const [key, value] of [
    ["content-type", null],
    ["content-type", "image/jpeg"],
    ["content-type", "image/png; charset=UTF-8"],
    ["content-length", null],
    ["content-length", "4"],
    ["content-length", "5.0"],
    ["content-length", "5, 5"],
    ["content-range", "bytes 0-4/6"],
    ["content-encoding", "gzip"],
    ["transfer-encoding", "chunked"],
    ["content-disposition", "inline; filename*=UTF-8''private.png"]
  ]) {
    const result = response()
    if (value === null) result.headers.delete(key)
    else result.headers.set(key, value)
    await rejectedResponse(result)
  }
})

test("a mismatched length cancels the download before the first read", async () => {
  const events = []
  const body = new ReadableStream(
    {
      pull(controller) {
        events.push("read")
        controller.close()
      },
      cancel() {
        events.push("cancel")
      }
    },
    { highWaterMark: 0 }
  )
  const result = response(body)
  result.headers.set("content-length", String(maximum + 1))
  await rejectedResponse(result)
  assert.deepEqual(events, ["cancel"])
})

test("short, malformed, and overlong streams fail even if headers match", async () => {
  await rejectedResponse(response(bytes.subarray(1)))
  for (const extra of ["private", Uint8Array.of(9)]) {
    let cancelled = false
    const stream = new ReadableStream(
      {
        start(controller) {
          controller.enqueue(bytes)
          controller.enqueue(extra)
        },
        pull(controller) {
          controller.close()
        },
        cancel() {
          cancelled = true
        }
      },
      { highWaterMark: 0 }
    )
    await rejectedResponse(response(stream))
    assert.equal(cancelled, true)
  }
})

test("errors from the machine, tab, download and stream never expose private details", async () => {
  for (const method of ["verify", "inspect", "download"]) {
    let attempted = false
    const f = fixture({
      async [method]() {
        attempted = true
        throw new Error("private /tmp/secret.png")
      }
    })
    await denied(f.pictures, offered(f))
    assert.equal(attempted, true)
    assert.equal(
      f.calls.some((call) => call.download),
      false
    )
  }
  const stream = new ReadableStream({
    pull(controller) {
      controller.error(new Error("private image data"))
    }
  })
  await rejectedResponse(response(stream))
})

test("a machine change after inspection or after streaming blocks the image", async () => {
  for (const stop of [2, 3]) {
    let checks = 0
    const f = fixture({
      async verify() {
        checks++
        if (checks === stop) throw new Error("private machine")
      }
    })
    await denied(f.pictures, offered(f))
    assert.equal(checks, stop)
    assert.equal(
      f.calls.some((call) => call.download),
      stop === 3
    )
  }
})

function pausedRead(stage) {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const events = []
  const checks = ["before", "inspected", "finished"]
  function visit(step) {
    events.push(step)
    if (step !== stage) return undefined
    entered.resolve(step)
    return release.promise
  }

  const f = fixture({
    async verify() {
      await visit(checks.shift())
    },
    async inspect() {
      await visit("inspect")
      return f.page
    },
    async download() {
      await visit("download")
      const stream = new ReadableStream(
        {
          async pull(controller) {
            await visit("stream")
            controller.enqueue(bytes.subarray(0, 2))
            controller.enqueue(bytes.subarray(2))
            controller.close()
          },
          cancel() {
            events.push("cancel")
          }
        },
        { highWaterMark: 0 }
      )
      return response(stream)
    }
  })
  return { f, entered, release, events }
}

test("revoking a pending read prevents later work and cancels any open stream", async () => {
  const stages = ["before", "inspect", "inspected", "download", "stream", "finished"]
  for (const [index, stage] of stages.entries()) {
    const { f, entered, release, events } = pausedRead(stage)
    const pending = denied(f.pictures, offered(f))
    try {
      assert.equal(await Promise.race([entered.promise, pending]), stage)
      f.offer(f.expected, { ...f.page, items: [] })
    } finally {
      release.resolve()
      await pending
    }
    const expected = stages.slice(0, index + 1)
    if (stage === "download" || stage === "stream") expected.push("cancel")
    assert.deepEqual(events, expected)
  }
})

test("an unchanged refresh during streaming preserves the handle and the exact bytes", async () => {
  const { f, entered, release } = pausedRead("stream")
  const token = offered(f)
  const pending = f.pictures.read(token)
  try {
    assert.equal(await Promise.race([entered.promise, pending]), "stream")
    assert.equal(offered(f), token)
  } finally {
    release.resolve()
    assert.deepEqual(await pending, bytes)
  }
})
