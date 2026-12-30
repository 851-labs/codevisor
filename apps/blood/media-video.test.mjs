import assert from "node:assert/strict"
import { test } from "node:test"

import { videoFormat, videoReader } from "./media-video.mjs"

const key = "6dd3382d-604e-4efe-985c-65c383848711"
const otherKey = "32b1609a-c002-4a1f-8acf-3126157aade1"
const chunkSize = 512 * 1024
const limit = 500 * 1024 * 1024
const denied = { message: "Video unavailable" }
const privateError = new Error("https://invalid.example/files/private-id")

function integer(value) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value)
  return bytes
}

function box(type, ...parts) {
  const body = Buffer.concat(parts)
  return Buffer.concat([integer(body.length + 8), Buffer.from(type), body])
}

function header(brand) {
  return box("ftyp", Buffer.from(brand), integer(0), Buffer.from(brand))
}

function movie(size = 100, brand = "isom") {
  const first = header(brand)
  const payload = Buffer.alloc(size - first.length - 8, "synthetic data")
  return Buffer.concat([first, box("mdat", payload)])
}

function reference(entry) {
  const table = box("dref", integer(0), integer(1), entry)
  return box("moov", box("trak", box("mdia", box("minf", box("dinf", table)))))
}

function attachment(bytes, mimeType = "video/mp4") {
  return {
    name: "Vidéo 1.mp4",
    mimeType,
    fileId: "private-id",
    kind: "file",
    sizeBytes: bytes.length
  }
}

function response(file, body, changes = {}, status = 200) {
  const headers = {
    "content-type": file.mimeType,
    "content-length": String(file.sizeBytes),
    ...changes
  }
  return new Response(body, { headers, status })
}

function stream(...parts) {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    }
  })
}

function stalled(...parts) {
  const waiting = Promise.withResolvers()
  let cancelled = false
  const body = new ReadableStream(
    {
      start(controller) {
        for (const part of parts) controller.enqueue(part)
      },
      pull() {
        waiting.resolve()
      },
      cancel() {
        cancelled = true
      }
    },
    { highWaterMark: 0 }
  )
  return { body, waiting: waiting.promise, cancelled: () => cancelled }
}

function fixture(bytes, options = {}) {
  const file = attachment(bytes, options.mimeType)
  const calls = []
  const signals = []
  const reader = videoReader({
    async verify(token) {
      calls.push(["verify", token])
      if (options.verify) return options.verify(token, file)
      return { ...file }
    },
    async download(id, preview, signal) {
      calls.push(["download", id, preview])
      signals.push(signal)
      if (options.download) return options.download(file, signal)
      return response(file, bytes)
    }
  })
  return { ...reader, calls, signals, file }
}

test("formats accept only bounded video files with gallery-safe names and identifiers", () => {
  const file = attachment(movie())
  for (const change of [
    { kind: "image" },
    { name: "" },
    { name: " x" },
    { name: "../x" },
    { name: "." },
    { name: "a\\b" },
    { name: "a:b" },
    { name: "a\u0000b" },
    { name: "a\u200bb" },
    { name: "\ud800" },
    { name: "x".repeat(257) },
    { name: "<codevisor-quote>" },
    { fileId: "" },
    { fileId: "a/b" },
    { fileId: "x".repeat(129) },
    { mimeType: "video/webm" },
    { mimeType: "video/mp4; codecs=avc1" },
    ...[0, -1, 1.5, "1", NaN, Infinity, limit + 1].map((sizeBytes) => ({ sizeBytes }))
  ])
    assert.equal(videoFormat({ ...file, ...change }), 0)
  assert.equal(videoFormat(null), 0)
  assert.equal(videoFormat({ ...file, sizeBytes: limit }), 1)
  assert.equal(videoFormat({ ...file, sizeBytes: 1 }), 1)
})

test("format codes and file brands agree even across fragmented transport headers", async () => {
  for (const [mimeType, brand, code] of [
    ["video/mp4", "mp42", 1],
    ["video/mp4", "iso6", 1],
    ["video/quicktime", "qt  ", 2],
    ["video/x-m4v", "M4V ", 3],
    ["video/x-m4v", "isom", 3]
  ]) {
    const bytes = movie(100, brand)
    const reader = fixture(bytes, {
      mimeType,
      download(file) {
        const parts = Array.from(bytes, (byte) => Uint8Array.of(byte))
        const disposition = "inline; filename*=UTF-8''Vid%C3%A9o%201.mp4"
        return response(file, stream(...parts), { "content-disposition": disposition })
      }
    })
    assert.equal(videoFormat(reader.file), code)
    assert.deepEqual(await reader.read(key, 0), bytes)
  }
})

test("one original download spans exact offsets and verifies again only after EOF", async () => {
  const bytes = movie(2 * chunkSize + 17)
  const reader = fixture(bytes, {
    download(file) {
      return response(file, stream(bytes.subarray(0, 7), bytes.subarray(7)))
    }
  })
  const start = [
    ["verify", key],
    ["download", "private-id", false]
  ]
  for (const offset of [0, chunkSize, 2 * chunkSize]) {
    const result = await reader.read(key, offset)
    assert.deepEqual(result, bytes.subarray(offset, offset + chunkSize))
    if (offset < 2 * chunkSize) assert.deepEqual(reader.calls, start)
  }
  assert.deepEqual(reader.calls, [...start, ["verify", key]])
  await assert.rejects(reader.read(key, bytes.length), denied)
  assert.equal(reader.signals.length, 1)
})

test("invalid requests never trigger downloads or resume a cancelled transfer", async () => {
  const reader = fixture(movie(chunkSize + 9))
  for (const token of [null, "private-id", key + "/x", [key]]) {
    await assert.rejects(reader.read(token, 0), denied)
  }
  for (const offset of [-1, 0.1, NaN, "0", chunkSize]) {
    await assert.rejects(reader.read(key, offset), denied)
  }
  assert.deepEqual(reader.calls, [])

  for (const [token, offset] of [
    [otherKey, chunkSize],
    [key, chunkSize + 1],
    [key, 1],
    [key, String(chunkSize)]
  ]) {
    await reader.read(key, 0)
    await assert.rejects(reader.read(token, offset), denied)
    assert.equal(reader.signals.at(-1).aborted, true)
    await assert.rejects(reader.read(key, chunkSize), denied)
  }
  assert.equal(reader.signals.length, 4)
})

test("invalid initial verification cannot start a request", async () => {
  for (const verify of [
    () => null,
    () => ({ ...attachment(movie()), kind: "image" }),
    () => {
      throw privateError
    }
  ]) {
    const reader = fixture(movie(), { verify })
    await assert.rejects(reader.read(key, 0), denied)
    assert.deepEqual(reader.calls, [["verify", key]])
  }
})

test("the final full chunk is withheld if the original object changes or access is revoked", async () => {
  const bytes = movie(chunkSize * 2)
  for (const change of [
    { name: "new.mp4" },
    { fileId: "new" },
    { kind: "image" },
    { mimeType: "video/x-m4v" },
    { sizeBytes: bytes.length + 1 },
    null
  ]) {
    const reader = fixture(bytes, {
      verify(token, file) {
        if (change === null && reader.signals.length) throw privateError
        return file
      }
    })
    await reader.read(key, 0)
    Object.assign(reader.file, change)
    await assert.rejects(reader.read(key, chunkSize), denied)
    assert.equal(reader.signals[0].aborted, true)
  }
})

test("response mismatches cancel before reading and unlock the original body", async () => {
  const bytes = movie()
  for (const [headers, status, redirected] of [
    [{}, 206],
    [{}, 302],
    [{}, 200, true],
    [{ "content-length": "0100" }],
    [{ "content-type": "video/quicktime" }],
    [{ "content-encoding": "gzip" }],
    [{ "transfer-encoding": "chunked" }],
    [{ "content-range": "bytes 0-99/100" }],
    [{ "content-disposition": "attachment" }],
    [{ "content-disposition": "inline; filename*=UTF-8''other.mp4" }]
  ]) {
    const source = stalled()
    const reader = fixture(bytes, {
      download(file) {
        const result = response(file, source.body, headers, status)
        if (redirected) Object.defineProperty(result, "redirected", { value: true })
        return result
      }
    })
    await assert.rejects(reader.read(key, 0), denied)
    assert.equal(source.cancelled(), true)
    assert.equal(source.body.locked, false)
  }
})

test("truncation, excess, invalid chunks and transport failures cannot satisfy exact length", async () => {
  const bytes = movie()
  for (const body of [
    null,
    stream(bytes.subarray(1)),
    stream(bytes, integer(1)),
    stream(movie(101)),
    stream("bytes"),
    stream(new Uint8Array()),
    new ReadableStream({
      start(controller) {
        controller.error(privateError)
      }
    })
  ]) {
    const reader = fixture(bytes, { download: (file) => response(file, body) })
    await assert.rejects(reader.read(key, 0), denied)
    assert.equal(reader.signals[0].aborted, true)
    if (body) assert.equal(body.locked, false)
  }
  const failed = fixture(bytes, {
    download() {
      throw privateError
    }
  })
  await assert.rejects(failed.read(key, 0), denied)
})

test("rejects playlists, incompatible brands, malformed boxes and reference movies", async () => {
  const url = Buffer.from("https://invalid.example/movie")
  for (const bytes of [
    Buffer.from("#EXTM3U\nhttps://invalid.example/movie"),
    movie(100, "qt  "),
    movie(100, "heic"),
    movie(100, "avif"),
    header("isom"),
    box("ftyp", Buffer.from("isom")),
    Buffer.concat([movie(), integer(4)]),
    Buffer.concat([movie(), integer(100), Buffer.from("free")]),
    Buffer.concat([movie(), box("moov", box("rmra", box("rmda", box("rdrf", url))))]),
    Buffer.concat([movie(), box("moov", box("cmov", url))]),
    ...["url ", "urn ", "alis"].map((type) =>
      Buffer.concat([movie(), reference(box(type, integer(0), url))])
    ),
    Buffer.concat([movie(), reference(box("url ", integer(1), url))])
  ])
    await assert.rejects(fixture(bytes).read(key, 0), denied)
  await assert.rejects(fixture(movie(), { mimeType: "video/quicktime" }).read(key, 0), denied)
})

test("split movie boxes distinguish embedded media from late external references", async () => {
  const data = movie(chunkSize - 3)
  data.write("rmra url https://invalid.example", 64)
  const local = Buffer.concat([data, reference(box("url ", integer(1)))])
  const reader = fixture(local)
  const first = await reader.read(key, 0)
  const last = await reader.read(key, chunkSize)
  assert.deepEqual(Buffer.concat([first, last]), local)

  const remote = fixture(Buffer.concat([data, reference(box("url ", integer(0)))]))
  await remote.read(key, 0)
  await assert.rejects(remote.read(key, chunkSize), denied)
})

test("replacement aborts a blocked read immediately without disturbing the new transfer", async () => {
  const bytes = movie(chunkSize + 1)
  const source = stalled(bytes.subarray(0, 10))
  const reader = fixture(bytes, {
    download(file) {
      return response(file, reader.signals.length === 1 ? source.body : bytes)
    }
  })
  const old = assert.rejects(reader.read(key, 0), denied)
  await source.waiting
  const next = reader.read(key, 0)
  assert.equal(reader.signals[0].aborted, true)
  assert.equal(source.cancelled(), true)
  assert.equal(source.body.locked, false)
  await old
  assert.deepEqual(await next, bytes.subarray(0, chunkSize))
  assert.deepEqual(await reader.read(key, chunkSize), bytes.subarray(chunkSize))
})

test("close cancels a stalled EOF check and releases the reader", async () => {
  const bytes = movie()
  const source = stalled(bytes)
  const reader = fixture(bytes, { download: (file) => response(file, source.body) })
  const result = assert.rejects(reader.read(key, 0), denied)
  await source.waiting
  reader.close()
  reader.close()
  await result
  assert.equal(source.body.locked, false)
  assert.equal(source.cancelled(), true)
  assert.equal(reader.calls.length, 2)
})

test("late download after replacement is discarded even when download ignores abort", async () => {
  const bytes = movie()
  const started = Promise.withResolvers()
  const late = Promise.withResolvers()
  const reader = fixture(bytes, {
    download(file) {
      if (reader.signals.length > 1) return response(file, bytes)
      started.resolve()
      return late.promise
    }
  })
  const old = assert.rejects(reader.read(key, 0), denied)
  await started.promise
  assert.deepEqual(await reader.read(otherKey, 0), bytes)
  await old
  const source = stalled()
  late.resolve(response(reader.file, source.body))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(source.cancelled(), true)
  assert.equal(source.body.locked, false)
})

test("deadlines interrupt uncooperative verification and idle downloads", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const wait = Promise.withResolvers()
  const blocked = fixture(movie(), { verify: () => wait.promise })
  const result = assert.rejects(blocked.read(key, 0), denied)
  t.mock.timers.tick(30_000)
  await result
  wait.resolve(blocked.file)
  await wait.promise
  assert.equal(blocked.signals.length, 0)

  const bytes = movie(chunkSize + 1)
  const source = stalled(bytes.subarray(0, chunkSize))
  const reader = fixture(bytes, { download: (file) => response(file, source.body) })
  await reader.read(key, 0)
  t.mock.timers.tick(30_000)
  assert.equal(source.cancelled(), true)
  assert.equal(source.body.locked, false)
  await assert.rejects(reader.read(key, chunkSize), denied)
})

test("overlapping continuations cancel the transfer without competing for bytes", async () => {
  const bytes = movie(chunkSize + 1)
  const source = stalled(bytes.subarray(0, chunkSize))
  const reader = fixture(bytes, { download: (file) => response(file, source.body) })
  await reader.read(key, 0)
  const first = assert.rejects(reader.read(key, chunkSize), denied)
  await source.waiting
  await assert.rejects(reader.read(key, chunkSize), denied)
  await first
  assert.equal(source.cancelled(), true)
  assert.equal(source.body.locked, false)
})

test("replacement during final verification cannot release stale bytes", async () => {
  const verifying = Promise.withResolvers()
  const late = Promise.withResolvers()
  const bytes = movie()
  const reader = fixture(bytes, {
    verify(token, file) {
      if (token === key && reader.signals.length) {
        verifying.resolve()
        return late.promise
      }
      return file
    }
  })
  const old = assert.rejects(reader.read(key, 0), denied)
  await verifying.promise
  assert.deepEqual(await reader.read(otherKey, 0), bytes)
  await old
  late.resolve(reader.file)
  assert.equal(reader.signals[0].aborted, true)
  assert.equal(reader.signals[1].aborted, false)
})

test("metadata in both QuickTime and ISO layouts must use local data", async () => {
  const first = header("qt  ")
  const media = Buffer.concat([
    integer(1),
    Buffer.from("mdat"),
    integer(0),
    integer(20),
    integer(7)
  ])
  const external = box("dinf", box("dref", integer(0), integer(1), box("url ", integer(0))))
  for (const prefix of [Buffer.alloc(0), integer(0)]) {
    const local = box("udta", box("meta", prefix, box("hdlr", integer(0))), integer(0))
    const bytes = Buffer.concat([first, local, media])
    const options = { mimeType: "video/quicktime" }
    assert.deepEqual(await fixture(bytes, options).read(key, 0), bytes)
    const remote = Buffer.concat([first, box("meta", prefix, external), media])
    await assert.rejects(fixture(remote, options).read(key, 0), denied)
  }
})

test("byte streams use bounded reads and ordinary streams cannot force unlimited carry", async () => {
  const bytes = movie(chunkSize * 10)
  const oversized = stalled(bytes)
  const reader = fixture(bytes, { download: (file) => response(file, oversized.body) })
  await assert.rejects(reader.read(key, 0), denied)
  assert.equal(oversized.cancelled(), true)
  assert.equal(oversized.body.locked, false)

  const bounded = fixture(bytes)
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    assert.deepEqual(await bounded.read(key, offset), bytes.subarray(offset, offset + chunkSize))
  }
})

test("progress cannot extend the total transfer deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const block = movie(chunkSize)
  block.writeUInt32BE(0, header("isom").length)
  const file = { ...attachment(block), sizeBytes: limit }
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(block)
    }
  })
  const reader = videoReader({
    verify: async () => file,
    download: async () => response(file, body)
  })
  for (let index = 0; index < 24; index++) {
    await reader.read(key, index * chunkSize)
    t.mock.timers.tick(25_000)
  }
  assert.equal(body.locked, false)
  await assert.rejects(reader.read(key, 24 * chunkSize), denied)
})
