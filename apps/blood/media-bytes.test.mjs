import assert from "node:assert/strict"
import { getEventListeners } from "node:events"
import { test } from "node:test"

import { mediaBytes } from "./media-bytes.mjs"
import { attachments } from "./prompt-fixture.mjs"

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
)
const mib = 1024 * 1024
const image = { ...attachments[0], sizeBytes: png.length }
const video = {
  ...attachments[1],
  name: "screen.mov",
  kind: "file",
  mimeType: "video/quicktime",
  sizeBytes: 64 * mib
}

function response(body = png, size = png.length, type = "image/png", status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": type, "Content-Length": String(size) }
  })
}

function request(overrides = {}) {
  return {
    attachment: video,
    preview: true,
    deadline: new AbortController().signal,
    requireCurrent() {},
    async download() {
      return response()
    },
    ...overrides
  }
}

function stream(pull) {
  let cancellations = 0
  const body = new ReadableStream(
    {
      pull,
      cancel() {
        cancellations++
      }
    },
    { highWaterMark: 0 }
  )
  return {
    body,
    assertCancelled() {
      assert.equal(cancellations, 1)
      assert.equal(body.locked, false)
    }
  }
}

test("image originals use the requested attachment and renderer format", async () => {
  const formats = [
    ["image/png", png],
    ["image/jpeg", Buffer.from("ffd8ffe0", "hex")],
    ["image/gif", Buffer.from("GIF89a")],
    ["image/webp", Buffer.from("RIFF0000WEBP")]
  ]
  for (const [mimeType, bytes] of formats) {
    const attachment = { ...image, mimeType, sizeBytes: bytes.length, name: "fern + 🌱" }
    const input = request({
      attachment,
      preview: false,
      async download(id, preview, signal) {
        assert.equal(id, attachment.fileId)
        assert.equal(preview, false)
        assert.equal(signal, input.deadline)
        const result = response(bytes, bytes.length, mimeType)
        result.headers.set(
          "Content-Disposition",
          "inline; filename*=UTF-8''fern%20%2B%20%F0%9F%8C%B1"
        )
        return result
      }
    })
    assert.deepEqual(await mediaBytes(input), bytes)
  }
})

test("large image and video previews use the server PNG length and preserve chunk order", async () => {
  for (const attachment of [video, { ...image, mimeType: "image/heic", sizeBytes: 40 * mib }]) {
    const chunks = [png.subarray(0, 3), png.subarray(3)]
    const { body } = stream((controller) => {
      if (chunks.length) controller.enqueue(chunks.shift())
      else controller.close()
    })
    const input = request({
      attachment,
      async download(id, preview, signal) {
        assert.equal(id, attachment.fileId)
        assert.equal(preview, true)
        assert.equal(signal, input.deadline)
        return response(body)
      }
    })
    assert.deepEqual(await mediaBytes(input), png)
    assert.equal(body.locked, false)
    assert.deepEqual(getEventListeners(input.deadline, "abort"), [])
  }
})

test("both byte limits are inclusive", async () => {
  const chunk = Buffer.alloc(mib)
  chunk.set(png)
  for (const preview of [true, false]) {
    const sizeBytes = preview ? mib : 32 * mib
    let remaining = sizeBytes
    const { body } = stream((controller) => {
      controller.enqueue(chunk)
      remaining -= chunk.length
      if (!remaining) controller.close()
    })
    const input = request({
      preview,
      attachment: { ...image, sizeBytes },
      download: async () => response(body, sizeBytes)
    })
    const bytes = await mediaBytes(input)
    assert.equal(bytes.length, sizeBytes)
    assert.deepEqual(bytes.subarray(-mib), chunk)
  }
})

test("unsupported originals and non-media previews never start downloads", async () => {
  let calls = 0
  const invalid = [
    [false, video],
    [false, { ...image, mimeType: "image/svg+xml" }],
    [false, { ...image, sizeBytes: 32 * mib + 1 }],
    [false, { ...image, sizeBytes: 0 }],
    [false, { ...image, sizeBytes: 1.5 }],
    [false, { ...image, kind: "file" }],
    [true, attachments[1]],
    [true, { ...image, kind: "file" }],
    [true, { ...video, kind: "image" }],
    [true, { ...image, fileId: "https://example.invalid/picture" }]
  ]
  for (const [preview, attachment] of invalid) {
    const input = request({
      preview,
      attachment,
      async download() {
        calls++
        return response()
      }
    })
    await assert.rejects(mediaBytes(input))
  }
  assert.equal(calls, 0)
})

test("originals keep the validated length even if the attachment changes during download", async () => {
  const attachment = { ...image }
  const source = stream((controller) => controller.close())
  const input = request({
    attachment,
    preview: false,
    async download() {
      attachment.sizeBytes++
      return response(source.body, attachment.sizeBytes)
    }
  })
  await assert.rejects(mediaBytes(input))
  source.assertCancelled()
})

test("originals enforce the attachment filename and raster signature", async () => {
  const renamed = response()
  renamed.headers.set("Content-Disposition", "inline; filename*=UTF-8''other.png")
  for (const result of [renamed, response(Buffer.alloc(png.length))]) {
    await assert.rejects(
      mediaBytes(request({ attachment: image, preview: false, download: async () => result }))
    )
    assert.equal(result.body.locked, false)
  }
})

test("previews cancel invalid responses before reading any bytes", async () => {
  const invalid = [
    (result) => result.headers.delete("content-length"),
    (result) => result.headers.set("content-length", "0"),
    (result) => result.headers.set("content-length", "0" + png.length),
    (result) => result.headers.set("content-length", "1.5"),
    (result) => result.headers.set("content-length", String(mib + 1)),
    (result) => result.headers.set("content-type", "image/jpeg"),
    (result) => result.headers.set("content-range", "bytes 0-67/100"),
    (result) => result.headers.set("transfer-encoding", "chunked"),
    (result) => result.headers.set("content-encoding", "gzip"),
    (result) => result.headers.set("content-disposition", "inline; filename*=UTF-8''screen.mov"),
    (result) => Object.defineProperty(result, "redirected", { value: true })
  ]
  for (const change of invalid) {
    let reads = 0
    const source = stream((controller) => {
      reads++
      controller.close()
    })
    const result = response(source.body)
    change(result)
    await assert.rejects(mediaBytes(request({ download: async () => result })))
    source.assertCancelled()
    assert.equal(reads, 0)
  }
})

test("previews reject failed, partial, missing, consumed, short and mislabeled bodies", async () => {
  const consumed = response()
  await consumed.arrayBuffer()
  for (const result of [
    response(png, png.length, "image/png", 404),
    response(png, png.length, "image/png", 206),
    response(null),
    consumed,
    response(png.subarray(1)),
    response(Buffer.alloc(png.length))
  ]) {
    const locked = result.body?.locked
    await assert.rejects(mediaBytes(request({ download: async () => result })))
    assert.equal(result.body?.locked, locked)
  }
})

test("a preview cannot stream beyond its declared length or emit non-byte chunks", async () => {
  for (const extra of [Buffer.of(1), "wrong"]) {
    const chunks = [png, extra]
    const source = stream((controller) => {
      if (chunks.length) controller.enqueue(chunks.shift())
      else controller.close()
    })
    await assert.rejects(mediaBytes(request({ download: async () => response(source.body) })))
    source.assertCancelled()
  }
})

test("already stale or aborted requests never start a download", async () => {
  let calls = 0
  const download = async () => {
    calls++
    return response()
  }
  const stale = request({
    download,
    requireCurrent() {
      throw new Error("stale")
    }
  })
  await assert.rejects(mediaBytes(stale), /stale/)
  await assert.rejects(mediaBytes(request({ download, deadline: AbortSignal.abort() })))
  assert.equal(calls, 0)
})

test("a stale request cancels the response at arrival or during streaming", async () => {
  for (const stage of ["arrival", "streaming"]) {
    let stale = false
    const source = stream((controller) => {
      if (stale) {
        controller.close()
        return
      }
      stale = true
      controller.enqueue(png)
    })
    const input = request({
      requireCurrent() {
        if (stale) throw new Error("stale")
      },
      async download() {
        stale = stage === "arrival"
        return response(source.body)
      }
    })
    await assert.rejects(mediaBytes(input))
    source.assertCancelled()
    assert.deepEqual(getEventListeners(input.deadline, "abort"), [])
  }
})

test("a response arriving after abort is cancelled without reading", async () => {
  const abort = new AbortController()
  const source = stream((controller) => controller.close())
  const input = request({
    deadline: abort.signal,
    async download() {
      abort.abort()
      return response(source.body)
    }
  })
  await assert.rejects(mediaBytes(input))
  source.assertCancelled()
  assert.deepEqual(getEventListeners(input.deadline, "abort"), [])
})

test("abort interrupts a pending body read and releases the stream", async () => {
  const abort = new AbortController()
  const reading = Promise.withResolvers()
  const source = stream(() => reading.resolve())
  const input = request({ deadline: abort.signal, download: async () => response(source.body) })
  const pending = mediaBytes(input)
  await reading.promise
  abort.abort()
  await assert.rejects(pending)
  source.assertCancelled()
  assert.deepEqual(getEventListeners(input.deadline, "abort"), [])
})

test("a stream failure releases the reader and abort listener", async () => {
  const source = stream((controller) => controller.error(new Error("interrupted")))
  const input = request({ download: async () => response(source.body) })
  await assert.rejects(mediaBytes(input))
  assert.equal(source.body.locked, false)
  assert.deepEqual(getEventListeners(input.deadline, "abort"), [])
})
