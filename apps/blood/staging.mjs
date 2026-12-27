import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, unlink } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, isAbsolute, join } from "node:path"

import { fileType, reference } from "./upload-rules.mjs"

const maximum = 500 * 1024 * 1024
const previewLimit = 32 * 1024 * 1024
const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")

function checkedName(path) {
  if (typeof path !== "string" || !path.isWellFormed() || !isAbsolute(path) || path.length > 32768)
    throw new Error("Choose a local file")
  const name = basename(path)
  if (!name.trim() || /[\\/\p{Cc}\p{Bidi_Control}]/u.test(name) || Buffer.byteLength(name) > 255)
    throw new Error("Choose a readable filename")
  return name
}

function uploadName(name) {
  if (Buffer.byteLength(name) <= 210) return name
  const dot = name.lastIndexOf(".")
  const ext = dot < 0 ? "" : name.slice(dot)
  const suffix = ext.length > 1 && Buffer.byteLength(ext) <= 33 ? ext : ""
  let room = 210 - Buffer.byteLength("…" + suffix)
  let prefix = ""
  for (const { segment } of new Intl.Segmenter().segment(name)) {
    room -= Buffer.byteLength(segment)
    if (room < 0) break
    prefix += segment
  }
  return prefix + "…" + suffix
}

function sameFile(a, b) {
  return (
    a.isFile() &&
    b.isFile() &&
    a.ino === b.ino &&
    a.dev === b.dev &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}

async function scratch() {
  const path = join(tmpdir(), "codevisor-blood-" + randomUUID())
  let file
  try {
    file = await open(path, "wx+", 0o600)
    await unlink(path)
    return file
  } catch (error) {
    await file?.close()
    if (file) await unlink(path).catch(() => {})
    throw error
  }
}

async function copy(input, staged, size) {
  const hash = createHash("sha256")
  let offset = 0
  const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, size))
  while (offset < size) {
    const { bytesRead } = await input.read(
      buffer,
      0,
      Math.min(size - offset, buffer.length),
      offset
    )
    if (!bytesRead) throw new Error("File shortened")
    hash.update(buffer.subarray(0, bytesRead))
    let written = 0
    while (written < bytesRead) {
      const result = await staged.write(buffer, written, bytesRead - written, offset + written)
      if (!result.bytesWritten) throw new Error("Unable to stage the selection")
      written += result.bytesWritten
    }
    offset += bytesRead
  }
  return hash.digest("hex")
}

async function* contents(file, size) {
  let offset = 0
  while (offset < size) {
    const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, size - offset))
    const { bytesRead } = await file.read(chunk, 0, chunk.length, offset)
    if (!bytesRead) throw new Error("Lost attachment data")
    offset += bytesRead
    yield chunk.subarray(0, bytesRead)
  }
}

function raster(data) {
  return (
    data.toString("hex", 0, 8) === "89504e470d0a1a0a" ||
    data.toString("hex", 0, 3) === "ffd8ff" ||
    ["GIF89a", "GIF87a"].includes(data.toString("latin1", 0, 6)) ||
    (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP")
  )
}

async function preview(staged, { mimeType, sizeBytes }) {
  if (!mimeType.startsWith("image/") || sizeBytes > previewLimit) return {}
  try {
    const original = Buffer.allocUnsafe(sizeBytes)
    let at = 0
    while (at < sizeBytes) {
      const { bytesRead } = await staged.read(original, at, sizeBytes - at, at)
      if (!bytesRead) return {}
      at += bytesRead
    }
    if (!raster(original)) return {}
    const { data, info } = await sharp(original, { limitInputPixels: 48_000_000 })
      .autoOrient()
      .resize(320, 280, { fit: "inside", withoutEnlargement: true })
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (info.channels !== 4 || data.length !== info.width * info.height * 4) return {}
    return { width: info.width, height: info.height, rgba: data.toString("base64") }
  } catch {
    return {}
  }
}

async function selected(path, limit) {
  const name = checkedName(path)
  const before = await lstat(path, { bigint: true })
  if (!before.isFile() || !limit || before.size > limit)
    throw new Error("File is too large or unavailable")
  const mode = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const input = await open(path, mode)
  let file
  try {
    const sizeBytes = Number(before.size)
    if (!sameFile(before, await input.stat({ bigint: true }))) throw new Error("File changed")
    file = await scratch()
    const sha256 = await copy(input, file, sizeBytes)
    if (
      !sameFile(before, await input.stat({ bigint: true })) ||
      !sameFile(before, await lstat(path, { bigint: true }))
    )
      throw new Error("File changed")
    const header = Buffer.alloc(Math.min(32, sizeBytes))
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length)
      throw new Error("Lost attachment data")
    const metadata = { name: uploadName(name), mimeType: fileType(name), sizeBytes, sha256, header }
    return { name, file, metadata }
  } catch (error) {
    await file?.close()
    throw error
  } finally {
    await input.close()
  }
}

export class Selections {
  #items = new Map()
  #limit
  #send
  #closed = false
  #bytes = 0

  constructor({ send, maxBytes = maximum } = {}) {
    this.#send = send
    this.#limit = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? Math.min(maximum, maxBytes) : 0
  }

  async stage(path) {
    if (this.#closed) throw new Error("Client closed")
    const item = await selected(path, this.#limit)
    try {
      const picture = await preview(item.file, item.metadata)
      const id = randomUUID()
      if (
        this.#closed ||
        this.#items.size >= 64 ||
        this.#bytes + item.metadata.sizeBytes > 10 * maximum
      )
        throw new Error("Attachment storage is full")
      this.#items.set(id, item)
      this.#bytes += item.metadata.sizeBytes
      return { id, name: item.name, ...picture }
    } catch (error) {
      await item.file.close()
      throw error
    }
  }

  valid(ids) {
    return (
      !this.#closed &&
      Array.isArray(ids) &&
      ids.length >= 1 &&
      ids.length <= 10 &&
      new Set(ids).size === ids.length &&
      Array.from(ids).every((id) => this.#items.has(id))
    )
  }

  async upload(ids) {
    if (!this.#send || !this.valid(ids)) throw new Error("Unavailable attachments")
    const attachments = []
    for (const id of ids) {
      const item = this.#items.get(id)
      if (!item) throw new Error("Selection changed")
      if (!item.receipt) {
        item.sending ??= this.#upload(item).finally(() => {
          item.sending = undefined
        })
        item.receipt = await item.sending
      }
      attachments.push(item.receipt)
    }
    if (!this.valid(ids) || new Set(attachments.map((a) => a.fileId)).size !== ids.length)
      throw new Error("Invalid attachment receipt")
    return Object.freeze(attachments)
  }

  async #upload({ file, metadata }) {
    return reference(await this.#send(metadata, contents(file, metadata.sizeBytes)), metadata)
  }

  async release(id) {
    const item = this.#items.get(id)
    if (!item) return
    this.#items.delete(id)
    this.#bytes -= item.metadata.sizeBytes
    await item.file.close()
  }

  async close() {
    this.#closed = true
    await Promise.all([...this.#items.keys()].map((id) => this.release(id)))
  }
}

export async function selection(line, files) {
  const failed = { route: "@stage", ok: false }
  if (!files || line.length > 65536 || !line.startsWith("@stage:")) return failed
  try {
    const { path, release } = JSON.parse(line.slice(7))
    if (typeof release === "string" && release && path === "") {
      await files.release(release)
      return { route: "@stage", ok: true }
    }
    if (release !== "" || typeof path !== "string") return failed
    return { route: "@stage", ok: true, asset: await files.stage(path) }
  } catch {
    return failed
  }
}
