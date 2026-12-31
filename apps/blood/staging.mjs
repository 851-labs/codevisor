import { createHash, randomUUID } from "node:crypto"
import { constants, fstatSync, lstatSync, unlinkSync } from "node:fs"
import { lstat, open } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, isAbsolute, join } from "node:path"

import {
  imageByteLimit,
  pastedImageName,
  pastedPng,
  pictureEdge,
  rasterType
} from "./image-input.mjs"
import * as raster from "./raster.mjs"
import { fileType, reference } from "./upload-rules.mjs"

export const maxAttachmentBytes = 500 * 1024 * 1024
export const attachmentLimit = 10
const blockSize = 256 * 1024
const selectionLimit = 64
const storageByteLimit = attachmentLimit * maxAttachmentBytes
export const thumbnailWidth = 640
export const thumbnailHeight = 560

export function decodePicture(bytes) {
  return decodeRaster(bytes, pictureEdge, pictureEdge)
}

export function decodeThumbnail(bytes) {
  return decodeRaster(bytes, thumbnailWidth, thumbnailHeight)
}

export function decodeMediaTile(bytes) {
  return decodeRaster(bytes, 192, 192)
}

export async function reducePicture({ pixels, width, height }, size) {
  return raster.resize(pixels, width, height, size.width, size.height)
}

export function clipboardPng(bytes) {
  const { original } = checkedRaster(bytes)
  return raster.clipboard(original)
}

export function checkedRaster(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error("Expected image bytes")
  if (bytes.byteLength > imageByteLimit) throw new Error("Image is too large")

  const original = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const mimeType = rasterType(original)
  if (!mimeType) throw new Error("Unsupported image")
  return { original, mimeType }
}

function checkedName(path) {
  if (typeof path !== "string" || !path.isWellFormed() || !isAbsolute(path) || path.length > 32768)
    throw new Error("Choose a local file")
  return attachmentName(basename(path))
}

export function attachmentName(name) {
  if (
    typeof name !== "string" ||
    name.length > 255 ||
    !name.isWellFormed() ||
    name === "." ||
    name === ".."
  )
    throw new Error("Choose a readable filename")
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
  const file = await open(path, "wx+", 0o600)
  try {
    const opened = fstatSync(file.fd, { bigint: true })
    const current = lstatSync(path, { bigint: true })
    if (!sameFile(opened, current) || current.nlink !== 1n) throw new Error("Scratch file changed")
    unlinkSync(path)
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

export async function* fileChunks(input, size) {
  if (!Number.isSafeInteger(size) || size < 0 || size > maxAttachmentBytes)
    throw new Error("Invalid attachment size")
  let offset = 0
  const buffer = Buffer.allocUnsafe(Math.min(blockSize, size))
  while (offset < size) {
    const { bytesRead } = await input.read(
      buffer,
      0,
      Math.min(size - offset, buffer.length),
      offset
    )
    if (!bytesRead) throw new Error("File shortened")
    yield buffer.subarray(0, bytesRead)
    offset += bytesRead
  }
}

async function copy(chunks, staged) {
  const hash = createHash("sha256")
  let offset = 0
  for await (const chunk of chunks) {
    hash.update(chunk)
    let written = 0
    while (written < chunk.length) {
      const length = Math.min(blockSize, chunk.length - written)
      const result = await staged.write(chunk, written, length, offset + written)
      if (!result.bytesWritten) throw new Error("Unable to stage the selection")
      written += result.bytesWritten
    }
    offset += chunk.length
  }
  return { sizeBytes: offset, sha256: hash.digest("hex") }
}

async function* contents(file, size) {
  let offset = 0
  while (offset < size) {
    const chunk = Buffer.allocUnsafe(Math.min(blockSize, size - offset))
    const { bytesRead } = await file.read(chunk, 0, chunk.length, offset)
    if (!bytesRead) throw new Error("Lost attachment data")
    offset += bytesRead
    yield chunk.subarray(0, bytesRead)
  }
}

function stagedImageLength({ mimeType, sizeBytes, header }) {
  if (!mimeType.startsWith("image/") || sizeBytes > imageByteLimit || !rasterType(header)) return 0
  return sizeBytes
}

async function imageBytes({ file, imageLength }) {
  const bytes = Buffer.allocUnsafe(imageLength)
  let offset = 0
  while (offset < imageLength) {
    const { bytesRead } = await file.read(
      bytes,
      offset,
      Math.min(blockSize, imageLength - offset),
      offset
    )
    if (!bytesRead) throw new Error("Lost attachment data")
    offset += bytesRead
  }
  return bytes
}

export async function decodeRaster(bytes, maxWidth, maxHeight) {
  const { original } = checkedRaster(bytes)
  const { pixels, width, height, channels } = await raster.decode(original, maxWidth, maxHeight)

  const dimensions = Number.isInteger(width) && Number.isInteger(height)
  const inside = width > 0 && width <= maxWidth && height > 0 && height <= maxHeight
  const rgba = channels === 4 && Buffer.isBuffer(pixels) && pixels.length === width * height * 4
  if (!dimensions || !inside || !rgba) throw new Error("Invalid image pixels")

  return { width, height, pixels }
}

async function thumbnail(bytes, compact = false) {
  const { width, height, pixels } = await decodeRaster(
    bytes,
    compact ? 96 : 320,
    compact ? 96 : 280
  )
  return { width, height, rgba: pixels.toString("base64") }
}

async function preview(item, compact) {
  if (!item.imageLength) return {}
  try {
    return await thumbnail(await imageBytes(item), compact)
  } catch {
    return {}
  }
}

async function* selectedChunks(path, before) {
  const mode = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const input = await open(path, mode)
  try {
    if (!sameFile(before, await input.stat({ bigint: true }))) throw new Error("File changed")
    yield* fileChunks(input, Number(before.size))
    if (
      !sameFile(before, await input.stat({ bigint: true })) ||
      !sameFile(before, await lstat(path, { bigint: true }))
    )
      throw new Error("File changed")
  } finally {
    await input.close()
  }
}

async function storedSelection(name, file, chunks) {
  const { sizeBytes, sha256 } = await copy(chunks, file)
  const header = Buffer.alloc(Math.min(32, sizeBytes))
  if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length)
    throw new Error("Lost attachment data")
  const metadata = { name: uploadName(name), mimeType: fileType(name), sizeBytes, sha256, header }
  return { name, file, metadata, imageLength: stagedImageLength(metadata) }
}

export class Selections {
  #items = new Map()
  #limit
  #local
  #sizes
  #closed = false
  #bytes = 0

  constructor({ send, maxBytes = maxAttachmentBytes, sizes = false } = {}) {
    this.#sizes = sizes
    this.#limit =
      Number.isSafeInteger(maxBytes) && maxBytes > 0 ? Math.min(maxAttachmentBytes, maxBytes) : 0
    this.#local = this.destination(send, this.#limit)
  }

  async stage(path) {
    this.#checkSpace()
    const name = checkedName(path)
    const before = await lstat(path, { bigint: true })
    if (!before.isFile() || !this.#limit || before.size > this.#limit)
      throw new Error("File is too large or unavailable")
    return this.#stage(name, selectedChunks(path, before))
  }

  draft(id) {
    const item = this.#items.get(id)
    if (this.#closed || !item) throw new Error("Unavailable attachment")
    const { name, file, metadata } = item
    const { sizeBytes, sha256 } = metadata

    const writeTo = async (destination) => {
      const saved = await copy(fileChunks(file, sizeBytes), destination)
      if (saved.sha256 !== sha256 || this.#items.get(id) !== item)
        throw new Error("Selection changed")
    }
    return { name, sizeBytes, sha256, writeTo }
  }

  async stageDraft({ name, sizeBytes, sha256 }, file) {
    attachmentName(name)
    if (
      typeof sha256 !== "string" ||
      !this.#limit ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 0 ||
      sizeBytes > this.#limit
    )
      throw new Error("Invalid draft attachment")
    this.#checkSpace(sizeBytes)
    return this.#stage(name, fileChunks(file, sizeBytes), { sha256 })
  }

  async stagePng(bytes, name = pastedImageName()) {
    this.#checkSpace()
    attachmentName(name)
    const { png, flatten } = pastedPng(bytes, this.#limit)
    let image = png
    if (flatten) image = await clipboardPng(png)
    if (image.length > Math.min(this.#limit, imageByteLimit)) throw new Error("Image is too large")
    const picture = await thumbnail(image)
    return this.#stage(name, [image], { picture })
  }

  #checkSpace(sizeBytes = 0) {
    if (this.#closed) throw new Error("Client closed")
    const full = this.#items.size >= selectionLimit || this.#bytes + sizeBytes > storageByteLimit
    if (full) throw new Error("Attachment storage is full")
  }

  async #stage(name, chunks, { picture, sha256 } = {}) {
    this.#checkSpace()
    const file = await scratch()
    try {
      const item = await storedSelection(name, file, chunks)
      if (sha256 !== undefined && item.metadata.sha256 !== sha256)
        throw new Error("Draft attachment changed")
      picture ??= await preview(item, sha256 !== undefined)
      this.#checkSpace(item.metadata.sizeBytes)

      const id = randomUUID()
      this.#items.set(id, item)
      this.#bytes += item.metadata.sizeBytes
      return {
        id,
        name: item.name,
        ...picture,
        ...(this.#sizes && { size_bytes: item.metadata.sizeBytes })
      }
    } catch (error) {
      await file.close()
      throw error
    }
  }

  valid(ids) {
    return (
      !this.#closed &&
      Array.isArray(ids) &&
      ids.length >= 1 &&
      ids.length <= attachmentLimit &&
      new Set(ids).size === ids.length &&
      Array.from(ids).every((id) => this.#items.has(id))
    )
  }

  uploadNames(ids) {
    if (!this.valid(ids)) return []
    return ids.map((id) => this.#items.get(id).metadata.name)
  }

  async original(id) {
    const item = this.#retainedImage(id)
    const bytes = await imageBytes(item)
    this.#retainedImage(id, item)
    return bytes
  }

  async picture(id) {
    const item = this.#retainedImage(id)
    const bytes = await this.original(id)
    const picture = await decodePicture(bytes)
    this.#retainedImage(id, item)
    return picture
  }

  #retainedImage(id, expected) {
    const item = this.#items.get(id)
    if (this.#closed || !item?.imageLength || (expected && item !== expected))
      throw new Error("Unavailable picture")
    return item
  }

  destination(send, maximum) {
    const selections = this.#items
    const receipts = new WeakMap()
    const valid = (ids) =>
      Number.isSafeInteger(maximum) &&
      maximum > 0 &&
      this.valid(ids) &&
      ids.every((id) => this.#items.get(id).metadata.sizeBytes <= maximum)
    const uploadNames = (ids) => (valid(ids) ? this.uploadNames(ids) : [])

    function forgetUpload(id, fileId) {
      const item = selections.get(id)
      if (item && receipts.get(item)?.receipt?.fileId === fileId) receipts.delete(item)
    }

    async function transfer({ file, metadata }) {
      return reference(await send(metadata, contents(file, metadata.sizeBytes)), metadata)
    }

    async function upload(ids) {
      if (!send || !valid(ids)) throw new Error("Unavailable attachments")
      const attachments = []
      for (const id of ids) {
        const item = selections.get(id)
        if (!item) throw new Error("Selection changed")
        let state = receipts.get(item)
        if (!state) {
          state = {}
          receipts.set(item, state)
        }
        if (!state.receipt) {
          state.sending ??= transfer(item).finally(() => {
            state.sending = undefined
          })
          state.receipt = await state.sending
        }
        attachments.push(state.receipt)
      }
      if (!valid(ids) || new Set(attachments.map((a) => a.fileId)).size !== ids.length)
        throw new Error("Invalid attachment receipt")
      return Object.freeze(attachments)
    }

    return { valid, uploadNames, forgetUpload, upload }
  }

  forgetUpload(id, fileId) {
    this.#local.forgetUpload(id, fileId)
  }

  upload(ids) {
    return this.#local.upload(ids)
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
  if (!files) return failed
  try {
    if (Buffer.isBuffer(line)) {
      return { route: "@stage", ok: true, asset: await files.stagePng(line) }
    }
    if (line.length > 65536 || !line.startsWith("@stage:")) return failed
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
