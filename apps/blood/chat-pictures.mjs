import { hash, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { assistantMedia } from "./assistant-media.mjs"
import { chatFileType } from "./chat-file-type.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { conversation, verifiedSession } from "./conversation.mjs"
import { rasterType } from "./image-input.mjs"
import { videoFormat } from "./media-video.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { validId } from "./records.mjs"
import { decodeThumbnail } from "./staging.mjs"
import { pictureLine, thumbnailTokens } from "./transcript-thumbnails.mjs"
import { validAttachments } from "./upload-rules.mjs"

const maxBytes = 32 * 1024 * 1024
const thumbnailBytes = 4 * 1024 * 1024
const thumbnailTimeoutMs = 1500
const historyHandleLimit = 1024
const types = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])
const displayFields = new Set(["id", "name", "image", "preview"])

export class ChatPictures {
  #views = []
  #recent = new Map()
  #inspect
  #download
  #verify
  #documents
  #recheck
  #botMedia

  constructor({ inspect, download, verify, documents = false, botMedia, recheck = false }) {
    this.#recheck = recheck
    this.#inspect = inspect
    this.#download = download
    this.#verify = verify
    this.#documents = documents
    this.#botMedia = botMedia
  }

  offer(expected, page, reply) {
    if (!displayedChat(expected, reply)) {
      this.#recent.delete(expected?.id)
      this.#views = this.#views.filter((view) => otherPane(view, expected))
      return
    }

    const tab = Object.freeze({ ...expected })
    const history = historyRange(reply)
    const active = this.#views.find((view) => isDeepStrictEqual(view.tab, tab))
    const previous = active ?? this.#saved(tab, history)
    if (staleHistory(previous, history)) return

    const peer = this.#views.find((view) => otherPane(view, tab))
    this.#views = peer ? [peer] : []
    this.#recent.delete(tab.id)
    if (history === null) return

    const retained = previous?.history?.key === history?.key ? previous : undefined
    const view = pictureView(tab, page, reply, history, retained, this.#documents)
    this.#views.unshift(view)
    if (history && view.handles.size) {
      this.#recent.set(tab.id, view)
      if (this.#recent.size > 16) this.#recent.delete(this.#recent.keys().next().value)
    }
  }

  #saved(tab, history) {
    const saved = this.#recent.get(tab.id)
    if (!history || saved?.history.key !== history.key || !isDeepStrictEqual(saved.tab, tab))
      return undefined
    const handles = new Map()
    for (const [token, handle] of saved.handles) handles.set(token, { ...handle })
    return { ...saved, handles }
  }

  owns(token) {
    return (
      this.#views.some((view) => view.handles.has(token)) || this.#botMedia?.has?.(token) === true
    )
  }

  read(token) {
    return this.#read(token, "original")
  }

  markupSource(token) {
    return this.#read(token, "markup")
  }

  thumbnail(token) {
    return this.#read(token, "thumbnail")
  }

  async video(token) {
    const { handle, requireCurrent } = this.#lookup(token)
    if (!videoFormat(handle.identity)) throw unavailable()
    await this.#revalidate(handle, requireCurrent)
    requireCurrent()
    const { fileId, name, mimeType, sizeBytes, kind } = handle.identity
    const file = { fileId, name, mimeType, sizeBytes, kind }
    if (handle.identity.sha256 !== undefined) file.sha256 = handle.identity.sha256
    return file
  }

  document(token) {
    if (!this.#documents) throw unavailable()
    const { handle, requireCurrent } = this.#lookup(token)
    const { fileId, name, mimeType, sizeBytes, kind } = handle.identity
    const file = Object.freeze({ fileId, name, mimeType, sizeBytes, kind })
    const type = chatFileType(file)
    if (!type) throw unavailable()
    return {
      file,
      type,
      verify: async () => {
        await this.#revalidate(handle, requireCurrent)
        requireCurrent()
        return true
      }
    }
  }

  async #revalidate(handle, requireCurrent) {
    const { expected } = handle.identity
    const { locator } = handle
    requireCurrent(await this.#verify())
    if (handle.verify) {
      await handle.verify()
      requireCurrent(await this.#verify())
      return
    }
    let page
    if (locator) page = await this.#inspect(expected, locator)
    else page = await this.#inspect(expected)
    requireCurrent()
    const view = requireCurrent(await this.#verify())

    if (locator && !currentCursor(page, view.history.cursor)) throw unavailable()
    try {
      if (locator && !locatedItem(page, locator)) throw unavailable()
      if (!samePicture(handle, page)) throw unavailable()
    } catch {
      if (locator) {
        view.handles.delete(handle.token)
        view.thumbnails.delete(handle.token)
      }
      throw unavailable()
    }
  }

  #lookup(token, thumbnail = false) {
    const current = () => this.#views.find((view) => view.handles.has(token))
    const handle = current()?.handles.get(token)
    if (!handle) {
      const bot = this.#botMedia?.lookup(token, thumbnail)
      if (!bot) throw unavailable()
      const requireCurrent = (verified) => {
        if (verified === false) throw unavailable()
        bot.requireCurrent()
      }
      requireCurrent()
      return { handle: bot, requireCurrent }
    }

    const requireCurrent = (verified) => {
      const view = current()
      if (verified === false || view?.handles.get(token) !== handle) throw unavailable()
      if (thumbnail && !view.thumbnails.has(token)) throw unavailable()
      return view
    }
    return { handle, requireCurrent }
  }

  async #read(token, kind) {
    const thumbnail = kind === "thumbnail"
    const { handle, requireCurrent } = this.#lookup(token, thumbnail)
    const { fileId, sizeBytes } = handle.identity
    if (handle.identity.kind !== "image" || (thumbnail && sizeBytes > thumbnailBytes))
      throw unavailable()

    try {
      requireCurrent()
      await this.#revalidate(handle, requireCurrent)
      requireCurrent()

      let deadline
      if (thumbnail) deadline = AbortSignal.timeout(thumbnailTimeoutMs)
      const response = await this.#download(fileId, deadline, sizeBytes)
      const bytes = await originalBytes(response, handle.identity, requireCurrent, deadline)
      requireCurrent()
      if (this.#recheck) await this.#revalidate(handle, requireCurrent)
      else if (handle.verify) await handle.verify()
      requireCurrent(await this.#verify())
      if (kind === "markup") return { bytes, name: handle.identity.name }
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

function staleHistory(previous, history) {
  return history && previous?.history && history.cursor < previous.history.cursor
}

function otherPane(view, tab) {
  if (!view.history || !validId(tab?.id) || view.tab.id === tab.id) return false
  return view.tab.workspaceId === tab.workspaceId && view.tab.pane !== tab.pane
}

function historyRange(reply) {
  const { history_key: key, history_first: first, history_request: request, cursor = 0 } = reply
  if (typeof key !== "string") return undefined
  if (!Number.isSafeInteger(first) || first < 0) return null
  if (!Number.isSafeInteger(cursor) || cursor < 0) return null

  let until = Number.MAX_SAFE_INTEGER
  if (request !== undefined && request !== "") {
    if (typeof request !== "string") return null
    until = Number(request)
    if (!Number.isSafeInteger(until) || String(until) !== request || until <= first) return null
  }
  return { key, first, until, cursor }
}

function currentCursor(page, cursor) {
  if (page?.eventCursor === undefined) return true
  return Number.isSafeInteger(page.eventCursor) && page.eventCursor >= cursor
}

function locatedItem(page, locator) {
  if (page?.items?.length !== 1) return false
  const [item] = page.items
  return item?.id === locator.id && item.sequence === locator.sequence
}

function inRange(sequence, history) {
  return sequence >= history.first && sequence < history.until
}

function pictureView(tab, page, reply, history, previous, documents) {
  const { items, offered } = pictures(tab, page, reply, history)
  const handles = mergeHandles(previous, items, history, offered, page, documents)
  if (!history) return { tab, handles, thumbnails: thumbnailTokens(reply) }

  const thumbnails = historyThumbnails(reply, handles)
  for (const token of handles.keys()) {
    if (handles.size <= historyHandleLimit) break
    if (!thumbnails.has(token)) handles.delete(token)
  }
  return { tab, history, handles, thumbnails }
}

function outsideWindow(handle, item, page) {
  const { locator, identity } = handle
  if (!item || item.sequence !== locator.sequence || item.revision !== identity.revision)
    return false
  const copy = { ...page, items: [item] }
  if (page.conversation !== undefined) {
    if (!Array.isArray(page.conversation) || page.conversation.length !== page.items.length)
      return false
    if (page.conversation.filter((row) => row?.id === locator.id).length !== 1) return false
    copy.conversation = [page.conversation[page.items.indexOf(item)]]
  }
  return samePicture(handle, copy)
}

function samePicture({ key, identity }, page) {
  const reply = conversation(identity.expected, page)
  const { offered } = pictures(identity.expected, page, reply)
  return isDeepStrictEqual(offered.get(key)?.identity, identity)
}

function mergeHandles(previous, items, history, offered, page, documents) {
  const handles = new Map()
  const prior = new Map()
  for (const handle of previous?.handles.values() ?? []) {
    prior.set(handle.key, handle)
    if (!history || inRange(handle.locator.sequence, history)) continue
    const id = handle.locator.id
    if (!items.has(id) || outsideWindow(handle, items.get(id), page))
      handles.set(handle.token, handle)
  }

  for (const [key, { file, identity, locator, document }] of offered) {
    const format = videoFormat(identity)
    if (!file.image && !format && !(document && documents)) continue
    let handle = prior.get(key)
    if (!unchanged(handle, identity, locator))
      handle = { key, identity, locator, token: randomUUID() }
    handles.set(handle.token, handle)
    if (document && documents) {
      file.transfer = handle.token
      if (document === "preview") file.quick_look = true
    }
    if (file.image || format) file.preview = handle.token
    if (format) {
      file.video_format = format
      file.video_size = identity.sizeBytes
    }
  }
  return handles
}

function unchanged(handle, identity, locator) {
  if (!handle || !isDeepStrictEqual(handle.locator, locator)) return false
  return isDeepStrictEqual(handle.identity, identity)
}

function historyThumbnails(reply, handles) {
  const files = Array.from(handles.values())
    .filter(({ identity }) => identity.kind === "image")
    .toSorted((a, b) => a.locator.sequence - b.locator.sequence)
    .map(({ token }) => ({ image: true, preview: token }))
  return thumbnailTokens({ ...reply, lines: [{ user: true, files }] })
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

function pictures(expected, page, reply, history) {
  const items = uniqueItems(page.items)
  const offered = new Map()
  for (const line of reply.lines) {
    if (!line?.message || !Array.isArray(line.files) || !line.files.length) continue
    if (!pictureLine(line, reply)) continue
    const item = items.get(line.message)
    if (item?.id !== line.message) continue
    if (!Number.isSafeInteger(item.revision) || item.revision < 0) continue
    const refs = pictureReferences(expected, page, item, line)
    if (!refs) continue

    let locator
    if (history) {
      if (!isMessageUuid(item.id)) continue
      if (!Number.isSafeInteger(item.sequence) || item.sequence !== line.position) continue
      if (!inRange(item.sequence, history)) continue
      locator = Object.freeze({ id: item.id, sequence: item.sequence, historyKey: history.key })
    }

    for (const [index, file] of line.files.entries()) {
      const ref = refs[index]
      const document = ref?.kind === "file" && chatFileType(ref)
      if (
        !eligible(file, ref) &&
        !((document || videoFormat(ref)) && eligibleFile(expected, page, item, file, ref))
      )
        continue
      const identity = pictureIdentity(expected, item, ref)
      offered.set(item.id + ":" + ref.fileId, { identity, file, locator, document })
    }
  }
  return { items, offered }
}

function pictureIdentity(expected, { role, revision }, ref) {
  const { fileId, name, mimeType, sizeBytes, kind } = ref
  return { expected, role, revision, fileId, name, mimeType, sizeBytes, kind }
}

function pictureReferences(expected, page, item, line) {
  if (line.user === true) {
    if (item.role !== "user" || !validAttachments(item.attachments)) return undefined
    return item.attachments
  }
  if (!activeSession(expected, page)) return undefined

  const refs = assistantMedia(item, page)
  if (refs?.length !== line.files.length) return undefined
  if (!refs.every((ref, index) => displayedFile(line.files[index], ref))) return undefined
  return refs
}

function activeSession(expected, page) {
  try {
    const session = verifiedSession(expected, page)
    return !session.isArchived && !session.archivedAt
  } catch {
    return false
  }
}

function displayedFile(file, ref) {
  return (
    file?.id === ref.fileId &&
    file.name === ref.name &&
    file.image === (ref.kind === "image") &&
    Object.keys(file).every((key) => displayFields.has(key))
  )
}

function eligibleFile(expected, page, item, file, ref) {
  if (!displayedFile(file, ref) || !activeSession(expected, page)) return false
  if (!publicSource(page) || item.sessionId !== expected.id || item.isGenerating !== false)
    return false
  const { origin, ...session } = page.session
  if (origin != null && !["codevisor", "imported", "herdman"].includes(origin)) return false
  if (!publicSource(session) || session.latestBotMessage != null) return false
  if (page.conversation === undefined) return true
  const mirror = page.conversation?.[page.items.indexOf(item)]
  return isDeepStrictEqual(mirror?.attachments, item.attachments)
}

function eligible(file, ref) {
  return (
    file?.image === true &&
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

export async function originalBytes(response, identity, requireCurrent, deadline) {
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
    if (identity.sha256 !== undefined && hash("sha256", bytes) !== identity.sha256)
      throw unavailable()
    if (identity.role === "assistant" && rasterType(bytes) !== identity.mimeType)
      throw unavailable()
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
