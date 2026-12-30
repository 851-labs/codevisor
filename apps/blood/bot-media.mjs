import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { assistantReferences } from "./assistant-media.mjs"
import { botRows, verifyPage } from "./bot-history.mjs"
import { verifyBot } from "./bot-roster.mjs"
import { chatFileType } from "./chat-file-type.mjs"
import { eligibleMedia } from "./media-bytes.mjs"
import { videoFormat } from "./media-video.mjs"
import { validId } from "./records.mjs"
import { validAttachments } from "./upload-rules.mjs"

const readerLimit = 2 ** 20
const thumbnailLimit = 8
const thumbnailBytes = 4 * 1024 * 1024

export class BotMedia {
  #get
  #view

  constructor(get) {
    this.#get = get
  }

  offer(owner, history, verify) {
    const previous = this.#view
    this.clear()
    const view = activeHome(owner, history, verify)
    if (!view) return

    const sameHome = previous?.scope === view.scope && isDeepStrictEqual(previous.owner, view.owner)
    const lines = displayedFiles(view, history, sameHome ? previous.messages : undefined)
    if (!lines) return

    history.reply.lines = lines
    this.#view = view
  }

  clear() {
    this.#view = undefined
  }

  lookup(token, thumbnail = false) {
    const current = () => {
      const view = this.#view
      if (thumbnail && !view?.thumbnails.has(token)) return undefined
      return view?.handles.get(token)
    }
    const handle = current()
    if (!handle) return undefined
    if (thumbnail && handle.identity.sizeBytes > thumbnailBytes) return undefined

    const requireCurrent = () => {
      if (current() !== handle) throw unavailable()
    }
    return {
      identity: handle.identity,
      requireCurrent,
      verify: () => this.#revalidate(handle, requireCurrent)
    }
  }

  async #checkOwner() {
    const view = this.#view
    try {
      if ((await view.verify()) === false) throw unavailable()
    } catch {
      if (this.#view === view) this.clear()
      throw unavailable()
    }
    if (this.#view !== view) throw unavailable()
  }

  async #revalidate({ source }, requireCurrent) {
    requireCurrent()
    await this.#checkOwner()
    requireCurrent()

    const page = await this.#read(source)
    requireCurrent()
    await this.#checkOwner()
    requireCurrent()

    if (!originalMessage(this.#view.owner, page, source)) {
      revokeMessage(this.#view, source.id)
      throw unavailable()
    }
    return true
  }

  async #read(source) {
    const view = this.#view
    const before = source.sequence + 1
    const path = "sessions/" + source.sessionId + "/conversation?limit=1&before=" + before
    try {
      return await this.#get(path)
    } catch {
      revokeMessage(view, source.id)
      throw unavailable()
    }
  }
}

function unavailable() {
  return new Error("Bot attachment unavailable")
}

function originalMessage(owner, page, source) {
  try {
    verifyPage(owner, page)
  } catch {
    return false
  }
  if (page.hasMore && source.sequence === 1) return false
  return page.messages.length === 1 && isDeepStrictEqual(page.messages[0], source)
}

function revokeMessage(view, id) {
  const message = view.messages.get(id)
  if (!message) return
  view.messages.delete(id)
  for (const { token } of message.slots.values()) {
    view.handles.delete(token)
    view.thumbnails.delete(token)
  }
}

function activeHome(owner, history, verify) {
  const reply = history?.reply
  if (owner?.state !== "active" || reply?.ok !== true || typeof verify !== "function")
    return undefined
  if (reply.archived || reply.waiting || reply.document != null || reply.thread_title)
    return undefined
  if (reply.route !== "bot:" + owner.id || !validId(reply.bot_scope)) return undefined
  if (!Array.isArray(history.rows) || !Array.isArray(reply.lines)) return undefined

  const expected = Object.freeze({ ...owner })
  try {
    verifyBot(owner, expected)
  } catch {
    return undefined
  }
  return {
    owner: expected,
    scope: reply.bot_scope,
    verify,
    handles: new Map(),
    messages: new Map(),
    thumbnails: new Set()
  }
}

function displayedFiles(view, { rows, reply }, retained) {
  const lines = reply.lines.slice()
  const messages = []
  const ids = new Set()
  let index = 0
  let sequence = 0
  for (const [position, line] of lines.entries()) {
    if (line?.marker) continue
    const row = rows[index++]
    if (
      !validId(line?.message) ||
      row?.line?.message !== line.message ||
      row.sequence !== line.bot_sequence
    )
      return undefined
    const id = line.message.toLowerCase()
    if (ids.has(id) || row.sequence <= sequence) return undefined
    ids.add(id)
    sequence = row.sequence

    if (line.notice || !line.files?.length) continue
    const message = displayedMessage(view.owner, row, line, retained?.get(line.message))
    if (!message) continue
    lines[position] = { ...line, files: message.files }
    messages.push(message)
  }
  if (!messages.length || index !== rows.length) return undefined

  let remaining = readerLimit - bytes({ ...reply, lines }) - 1
  for (const message of messages.toReversed()) remaining = offerFiles(view, message, remaining)
  return lines
}

function displayedMessage(owner, row, line, previous) {
  const { source } = row
  if (!source || !["bot", "user"].includes(source.sender)) return undefined
  if (source.sequence !== row.sequence || !Number.isSafeInteger(source.sequence + 1))
    return undefined
  if (source.createdAt !== row.createdAt || !Array.isArray(line.files)) return undefined

  const retained = isDeepStrictEqual(previous?.source, source) ? previous : undefined
  const projection = retained?.projection ?? projectMessage(owner, source)
  if (!projection || !matchesLine(projection, row, line)) return undefined
  const files = projection.files.map((file) => ({ ...file }))
  return { source, projection, retained, files }
}

function projectMessage(owner, source) {
  try {
    const [projected] = botRows(owner, { messages: [source], working: false, hasMore: false })
    return projected.line
  } catch {
    return undefined
  }
}

function matchesLine(projection, row, line) {
  const { stamp, files, bot_recall: recall, ...fields } = line
  if (recall !== row.recall) return false
  if (stamp !== undefined && typeof stamp !== "string") return false
  const labels = projection.files
  if (labels?.length !== files.length || !isDeepStrictEqual(row.line.files, labels)) return false
  if (!labels.every((label, index) => label.name === files[index]?.name)) return false

  const expected = { ...projection, bot_sequence: row.sequence }
  return isDeepStrictEqual({ ...fields, files: labels }, expected)
}

function bytes(value) {
  return Buffer.byteLength(JSON.stringify(value))
}

function offerFiles(view, message, remaining) {
  const { files, source, projection, retained } = message
  const snapshot = retained?.source ?? structuredClone(source)
  const slots = new Map()
  for (let index = files.length - 1; index >= 0; index--) {
    const label = files[index]
    const file = { ...label, id: "file-" + index }
    const handle = offerFile(file, message, snapshot, index)
    const cost = bytes(file) - bytes(label)
    if (cost >= remaining) continue

    remaining -= cost
    files[index] = file
    if (!handle) continue
    slots.set(index, handle)
    view.handles.set(handle.token, handle)
    if (file.image && view.thumbnails.size < thumbnailLimit) view.thumbnails.add(handle.token)
  }
  if (slots.size) view.messages.set(source.id, { source: snapshot, projection, slots })
  return remaining
}

function offerFile(file, { source, retained }, snapshot, index) {
  const ref = source.attachments[index]
  const [identity] = assistantReferences([ref]) ?? []
  if (!identity || file.name !== ref.name) return undefined
  if (source.sender === "user" && !validAttachments([ref])) return undefined

  const image = eligibleMedia(ref, false)
  const format = videoFormat(ref)
  const document = chatFileType(ref)
  if (!image && !format && !document) return undefined

  const handle = retained?.slots.get(index) ?? {
    identity: Object.freeze(identity),
    source: snapshot,
    token: randomUUID()
  }
  file.image = image
  if (image || format) file.preview = handle.token
  if (document) file.transfer = handle.token
  if (document === "preview") file.quick_look = true
  if (format) {
    file.video_format = format
    file.video_size = ref.sizeBytes
  }
  return handle
}
