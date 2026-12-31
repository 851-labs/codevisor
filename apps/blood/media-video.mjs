import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { hasHiddenTag, isMessageUuid } from "./quote-tags.mjs"
import { validId } from "./records.mjs"
import { validName } from "./upload-rules.mjs"

const chunkSize = 512 * 1024
const carryLimit = 4 * 1024 * 1024
const videoLimit = 500 * 1024 * 1024
const readTimeout = 30_000
const transferTimeout = 600_000
const formats = new Map([
  ["video/mp4", 1],
  ["video/quicktime", 2],
  ["video/x-m4v", 3]
])

export function videoFormat(attachment) {
  if (attachment?.kind !== "file") return 0
  const { fileId, name, mimeType, sizeBytes } = attachment
  if (!validId(fileId) || !videoName(name)) return 0
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > videoLimit) return 0
  return formats.get(mimeType) ?? 0
}

export function videoReader({ download, verify }) {
  let current

  function close() {
    const previous = current
    current = undefined
    previous?.stop()
  }

  async function read(key, offset) {
    if (offset === 0) {
      close()
      if (!isMessageUuid(key)) throw unavailable()
      current = transfer(key, download, verify)
    }

    const active = current
    if (!active) throw unavailable()
    try {
      const bytes = await active.read(key, offset)
      if (active !== current) throw unavailable()
      if (active.finished()) current = undefined
      return bytes
    } catch {
      if (active === current) close()
      throw unavailable()
    }
  }

  return { read, close }
}

function videoName(name) {
  return (
    validName(name) &&
    name.length <= 256 &&
    name === name.trim() &&
    !/\p{Cf}/u.test(name) &&
    !hasHiddenTag(name)
  )
}

function unavailable() {
  return new Error("Video unavailable")
}

function identity({ name, mimeType, fileId, kind, sizeBytes, sha256 }) {
  return { name, mimeType, fileId, kind, sizeBytes, sha256 }
}

function transfer(key, download, verify) {
  const controller = new AbortController()
  const { signal } = controller
  const deadline = setTimeout(stop, transferTimeout)
  deadline.unref()
  let timeout
  let file
  let body
  let inspect
  let digest
  let offset = 0
  let busy = false

  function clearTimers() {
    clearTimeout(timeout)
    clearTimeout(deadline)
  }

  function stop() {
    clearTimers()
    controller.abort()
    body?.cancel()
    body = undefined
  }

  function arm() {
    clearTimeout(timeout)
    timeout = setTimeout(stop, readTimeout)
    timeout.unref()
  }

  async function start() {
    file = identity(await verify(key))
    signal.throwIfAborted()
    if (!videoFormat(file)) throw unavailable()
    inspect = movieInspector(file)
    if (file.sha256 !== undefined) digest = createHash("sha256")

    const response = await download(file.fileId, false, signal, file.sizeBytes)
    if (signal.aborted || response.bodyUsed || !response.body) {
      void response.body?.cancel().catch(() => {})
      throw unavailable()
    }
    body = videoBody(response.body, signal)
    if (!matchesResponse(response, file)) throw unavailable()
  }

  async function chunk() {
    if (!file) await start()
    signal.throwIfAborted()
    const bytes = await body.read(file.sizeBytes - offset)
    signal.throwIfAborted()
    offset += bytes.length

    inspect(bytes, finished())
    digest?.update(bytes)
    if (finished()) {
      if (digest && digest.digest("hex") !== file.sha256) throw unavailable()
      await body.end()
      body = undefined
      signal.throwIfAborted()
      if (!isDeepStrictEqual(file, identity(await verify(key)))) throw unavailable()
    }
    return bytes
  }

  function finished() {
    return offset === file?.sizeBytes
  }

  async function read(requestedKey, position) {
    signal.throwIfAborted()
    if (busy || requestedKey !== key || position !== offset) throw unavailable()
    busy = true
    arm()
    const interrupted = Promise.withResolvers()
    const interrupt = () => interrupted.reject(unavailable())
    signal.addEventListener("abort", interrupt, { once: true })
    try {
      const bytes = await Promise.race([chunk(), interrupted.promise])
      signal.throwIfAborted()
      if (finished()) clearTimers()
      else arm()
      return bytes
    } finally {
      signal.removeEventListener("abort", interrupt)
      busy = false
    }
  }

  return { read, stop, finished }
}

function streamReader(stream) {
  try {
    const reader = stream.getReader({ mode: "byob" })
    return { reader, pull: (size) => reader.read(new Uint8Array(size), { min: size }) }
  } catch {
    const reader = stream.getReader()
    return { reader, pull: () => reader.read() }
  }
}

function videoBody(stream, signal) {
  const { reader, pull } = streamReader(stream)
  let pending

  async function receive(size) {
    const { done, value } = await pull(size)
    signal.throwIfAborted()
    if (done || !(value instanceof Uint8Array) || !value.length) throw unavailable()
    return value
  }

  async function read(remaining) {
    const bytes = Buffer.alloc(Math.min(chunkSize, remaining))
    let written = 0
    while (written < bytes.length) {
      const space = bytes.length - written
      const next = pending ?? (await receive(space))
      if (next.length > remaining - written || next.length > space + carryLimit) throw unavailable()
      const count = Math.min(next.length, space)
      bytes.set(next.subarray(0, count), written)
      written += count
      const tail = next.subarray(count)
      if (!tail.length) pending = undefined
      else if (pending) pending = tail
      else pending = Buffer.from(tail)
    }
    return bytes
  }

  async function end() {
    const { done } = await pull(1)
    signal.throwIfAborted()
    if (!done) throw unavailable()
    reader.releaseLock()
  }

  function cancel() {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
    pending = undefined
  }

  return { read, end, cancel }
}

function matchesResponse(response, { name, mimeType, sizeBytes }) {
  const { headers } = response
  const disposition = headers.get("content-disposition")
  return (
    response.status === 200 &&
    response.redirected === false &&
    !headers.has("content-range") &&
    !headers.has("content-encoding") &&
    !headers.has("transfer-encoding") &&
    headers.get("content-type") === mimeType &&
    headers.get("content-length") === String(sizeBytes) &&
    (disposition === null || disposition === "inline; filename*=UTF-8''" + encodeURIComponent(name))
  )
}

const containers = new Set([
  "moov",
  "trak",
  "mdia",
  "minf",
  "dinf",
  "edts",
  "udta",
  "meta",
  "moof",
  "traf"
])
const references = new Set(["rmra", "rmda", "rdrf", "cmov", "url ", "urn ", "alis", "rsrc"])
const mp4Brands = new Set(["isom", "mp41", "mp42", "avc1", "hvc1", "hev1"])

function validBrand(type, brand) {
  if (type === "video/quicktime") return brand === "qt  "
  if (brand === "M4V " || brand === "M4VH" || brand === "M4VP") return type === "video/x-m4v"
  return mp4Brands.has(brand) || /^iso[2-9]$/.test(brand)
}

function movieInspector(file) {
  const boxes = movie(file)
  let request = boxes.next()
  let received = 0

  return (bytes, final) => {
    let position = 0
    while (position < bytes.length) {
      if (request.done) throw unavailable()
      const { size, buffer } = request.value
      const count = Math.min(size - received, bytes.length - position)
      buffer?.set(bytes.subarray(position, position + count), received)
      position += count
      received += count
      if (received === size) {
        request = boxes.next(buffer)
        received = 0
      }
    }
    if (final !== request.done) throw unavailable()
  }
}

function field(size) {
  return { size, buffer: Buffer.alloc(size) }
}

function* boxHeader(remaining, knownSize) {
  if (remaining < 8) throw unavailable()
  let size = knownSize ?? (yield field(4)).readUInt32BE()
  const type = (yield field(4)).toString("latin1")
  const extended = size === 1
  const prefix = extended ? 16 : 8
  if (remaining < prefix) throw unavailable()
  if (extended) size = Number((yield field(8)).readBigUInt64BE())
  else if (size === 0 && type === "mdat") size = remaining
  if (size < prefix || size > remaining) throw unavailable()
  return { type, size, payload: size - prefix }
}

function* movie({ sizeBytes, mimeType }) {
  const first = yield* boxHeader(sizeBytes)
  if (first.type !== "ftyp" || first.payload < 8 || first.payload % 4 || first.size > chunkSize)
    throw unavailable()
  const brand = (yield field(8)).toString("latin1", 0, 4)
  if (!validBrand(mimeType, brand)) throw unavailable()
  if (first.payload > 8) yield { size: first.payload - 8 }

  const state = { media: false, count: 0 }
  yield* children(sizeBytes - first.size, state, 0)
  if (!state.media) throw unavailable()
}

function* children(remaining, state, depth, parent) {
  if (depth > 16) throw unavailable()
  let firstSize
  if (parent === "meta") {
    if (remaining < 4) throw unavailable()
    const prefix = (yield field(4)).readUInt32BE()
    if (prefix === 0) remaining -= 4
    else firstSize = prefix
  }
  while (remaining) {
    if (parent === "udta" && remaining === 4) {
      if ((yield field(4)).readUInt32BE() !== 0) throw unavailable()
      return
    }
    if (++state.count > 100_000) throw unavailable()
    const { type, size, payload } = yield* boxHeader(remaining, firstSize)
    firstSize = undefined
    remaining -= size
    if (references.has(type) || type === "ftyp") throw unavailable()
    if (type === "mdat" && depth === 0 && payload) state.media = true
    if (type === "dref") yield* dataReferences(payload)
    else if (containers.has(type)) yield* children(payload, state, depth + 1, type)
    else if (payload) yield { size: payload }
  }
}

function* dataReferences(remaining) {
  if (remaining < 8) throw unavailable()
  const table = yield field(8)
  const count = table.readUInt32BE(4)
  if (table.readUInt32BE() !== 0 || !count || count > 1024) throw unavailable()
  remaining -= 8
  for (let index = 0; index < count; index++) {
    const { type, size, payload } = yield* boxHeader(remaining)
    if ((type !== "url " && type !== "alis") || payload !== 4) throw unavailable()
    if ((yield field(4)).readUInt32BE() !== 1) throw unavailable()
    remaining -= size
  }
  if (remaining) throw unavailable()
}
