import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { conversation } from "./conversation.mjs"
import { validId } from "./records.mjs"
import { decodeThumbnail } from "./staging.mjs"
import { thumbnailTokens } from "./transcript-thumbnails.mjs"

const maxBytes = 32 * 1024 * 1024
const thumbnailBytes = 4 * 1024 * 1024
const thumbnailTimeoutMs = 1500
const types = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])

export class ChatPictures {
  #handles = new Map()
  #thumbnails = new Set()
  #inspect
  #download
  #verify

  constructor({ inspect, download, verify }) {
    this.#inspect = inspect
    this.#download = download
    this.#verify = verify
  }

  offer(expected, page, reply) {
    const previous = new Map()
    for (const handle of this.#handles.values()) previous.set(handle.key, handle)
    this.#handles.clear()
    this.#thumbnails.clear()
    if (!displayedChat(expected, reply)) return

    const tab = Object.freeze({ ...expected })
    for (const [key, { file, identity }] of pictures(tab, page, reply)) {
      let handle = previous.get(key)
      if (!isDeepStrictEqual(handle?.identity, identity))
        handle = { key, identity, token: randomUUID() }
      this.#handles.set(handle.token, handle)
      file.preview = handle.token
    }
    this.#thumbnails = thumbnailTokens(reply)
  }

  read(token) {
    return this.#read(token, "original")
  }

  thumbnail(token) {
    return this.#read(token, "thumbnail")
  }

  async #read(token, kind) {
    const handle = this.#handles.get(token)
    if (!handle) throw unavailable()
    const { expected, fileId, sizeBytes } = handle.identity
    const thumbnail = kind === "thumbnail"
    if (thumbnail && sizeBytes > thumbnailBytes) throw unavailable()

    const requireCurrent = (verified) => {
      if (verified === false || this.#handles.get(token) !== handle) throw unavailable()
      if (thumbnail && !this.#thumbnails.has(token)) throw unavailable()
    }

    try {
      requireCurrent()
      requireCurrent(await this.#verify())
      const page = await this.#inspect(expected)
      requireCurrent()
      requireCurrent(await this.#verify())

      const reply = conversation(expected, page)
      const fresh = pictures(expected, page, reply).get(handle.key)
      if (!isDeepStrictEqual(fresh?.identity, handle.identity)) throw unavailable()

      let deadline
      if (thumbnail) deadline = AbortSignal.timeout(thumbnailTimeoutMs)
      const response = await this.#download(fileId, deadline)
      const bytes = await originalBytes(response, handle.identity, requireCurrent, deadline)
      requireCurrent()
      requireCurrent(await this.#verify())
      if (!thumbnail) return bytes

      const picture = await decodeThumbnail(bytes)
      requireCurrent()
      requireCurrent(await this.#verify())
      return picture
    } catch {
      throw unavailable()
    }
  }
}

function unavailable() {
  return new Error("Image unavailable")
}

function displayedChat(expected, reply) {
  if (!expected || reply?.ok !== true || reply.route !== expected.id) return false
  return (
    [expected.id, expected.serverId, expected.projectId, expected.workspaceId].every(validId) &&
    typeof expected.createdAt === "string" &&
    expected.createdAt.length > 0
  )
}

function uniqueItems(items) {
  const result = new Map()
  for (const item of items) {
    if (!validId(item?.id)) continue
    const key = item.id.toLowerCase()
    result.set(key, result.has(key) ? null : item)
  }
  return result
}

function pictures(expected, page, reply) {
  const items = uniqueItems(page.items)
  const result = new Map()
  for (const line of reply.lines) {
    if (!line.user || !line.message || !line.files?.length) continue
    const item = items.get(line.message)
    if (item?.id !== line.message) continue
    if (!Number.isSafeInteger(item.revision) || item.revision < 0) continue

    for (const [index, file] of line.files.entries()) {
      const ref = item.attachments?.[index]
      if (!eligible(file, ref)) continue
      const { fileId, name, mimeType, sizeBytes, kind } = ref
      const identity = {
        expected,
        revision: item.revision,
        fileId,
        name,
        mimeType,
        sizeBytes,
        kind
      }
      result.set(item.id + ":" + fileId, { identity, file })
    }
  }
  return result
}

function eligible(file, ref) {
  return (
    file.image === true &&
    ref?.kind === "image" &&
    file.id === ref.fileId &&
    file.name === ref.name &&
    types.has(ref.mimeType) &&
    ref.sizeBytes > 0 &&
    ref.sizeBytes <= maxBytes
  )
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

async function originalBytes(response, identity, requireCurrent, deadline) {
  if (!response?.body || response.bodyUsed) throw unavailable()
  const reader = response.body.getReader()
  const cancel = () => reader.cancel().catch(() => {})
  deadline?.addEventListener("abort", cancel, { once: true })
  try {
    deadline?.throwIfAborted()
    requireCurrent()
    if (!matchesResponse(response, identity)) throw unavailable()

    const bytes = Buffer.alloc(identity.sizeBytes)
    let offset = 0
    while (true) {
      const { done, value } = await reader.read()
      deadline?.throwIfAborted()
      requireCurrent()
      if (done) break
      if (!(value instanceof Uint8Array) || value.byteLength > bytes.length - offset)
        throw unavailable()
      bytes.set(value, offset)
      offset += value.byteLength
    }
    if (offset !== bytes.length) throw unavailable()
    return bytes
  } catch {
    if (deadline) void cancel()
    else await reader.cancel()
    throw unavailable()
  } finally {
    deadline?.removeEventListener("abort", cancel)
    reader.releaseLock()
  }
}
