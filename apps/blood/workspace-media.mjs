import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { mediaEntry } from "./gallery.mjs"
import { eligibleMedia, mediaBytes } from "./media-bytes.mjs"
import { locateMedia, sameMediaSession } from "./media-origin.mjs"
import { videoFormat } from "./media-video.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { decodeMediaTile } from "./staging.mjs"
import { videoChannel } from "./video-wire.mjs"
import { gallerySnapshot, publicRow } from "./workspace-gallery.mjs"

const first = /^media:(tree:\d{1,4})$/
const next =
  /^@media-(page|more|tile):([a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12})$/
const mediaLimit = 2048

export function workspaceMediaRoute(line) {
  return typeof line === "string" && (first.test(line) || next.test(line))
}

function clean(item) {
  if (!publicRow(item) || !publicRow(item.attachment) || !eligibleMedia(item.attachment, true))
    return false
  const { sessionId, itemId, source, attachment, createdAt } = item
  const { name } = attachment
  return (
    validId(sessionId) &&
    timestamp(createdAt) &&
    (source === "message" || source === "tool") &&
    typeof itemId === "string" &&
    itemId.length > 0 &&
    itemId.length <= 512 &&
    !/[\p{Cc}\p{Cf}]/u.test(itemId) &&
    itemId.isWellFormed() &&
    typeof name === "string" &&
    name.isWellFormed() &&
    name === name.trim() &&
    name !== "." &&
    name !== ".." &&
    !/[/\\:]/.test(name) &&
    !hasHiddenTag(name) &&
    !!mediaEntry(item)
  )
}

function card(source, id) {
  const seconds = source.durationSeconds
  const format = videoFormat(source.attachment)
  const entry = mediaEntry(source)
  const duration =
    entry.kind === "video" && Number.isFinite(seconds) && seconds >= 0 && seconds <= 604800
      ? Math.round(seconds)
      : undefined
  return {
    ...entry,
    id,
    media_tile: true,
    media_full: eligibleMedia(source.attachment, false),
    media_duration: duration,
    ...(format ? { video_format: format, video_size: source.attachment.sizeBytes } : {})
  }
}

function grouped(rows, members) {
  const groups = new Map()
  const duplicates = new Map()
  for (const row of rows) {
    const key = row?.attachment?.fileId
    duplicates.set(key, (duplicates.get(key) ?? 0) + 1)
  }
  for (const row of rows) {
    if (!clean(row) || duplicates.get(row.attachment.fileId) !== 1) continue
    const session = members.get(row.sessionId)
    if (!session) continue
    if (!groups.has(session)) groups.set(session, [])
    groups.get(session).push(row)
  }
  return groups
}

async function authorized(rows, members, get) {
  const pending = [...grouped(rows, members)]
  const results = new Map()
  async function identify() {
    while (pending.length) {
      const [session, sources] = pending.shift()
      const verified = await locateMedia(session, sources, get)
      for (const [row, locator] of verified) results.set(row, locator)
    }
  }
  await Promise.all([identify(), identify(), identify()])
  return results
}

function issue(list, data, sources, before, after) {
  const entries = []
  let truncated = false
  for (const source of data.media) {
    const locator = sources.get(source)
    if (!locator || list.keys.size === mediaLimit) {
      truncated = true
      continue
    }
    const session = before.get(source.sessionId)
    if (!sameMediaSession(session, after.get(source.sessionId))) throw changed()
    const file = source.attachment.fileId
    if (list.files.has(file)) continue
    const id = randomUUID()
    list.files.add(file)
    list.keys.set(id, { source, locator, session, id })
    entries.push(card(source, id))
  }
  const cursor = data.nextBefore
  const valid =
    typeof cursor === "string" &&
    /^[\w-]{1,2048}$/.test(cursor) &&
    !list.cursors.has(cursor) &&
    list.keys.size < mediaLimit &&
    list.cursors.size < 256
  if (valid) {
    list.cursors.add(cursor)
    list.next = { cursor, key: randomUUID() }
  } else list.next = undefined
  return {
    ok: true,
    entries,
    media_next: list.next?.key,
    truncated: truncated || !!(cursor && !valid)
  }
}

function changed() {
  return new Error("Media unavailable")
}

export function workspaceMedia(context, get, download, chatVideo) {
  let sheet
  let work
  let ready
  const video = videoChannel({
    download,
    async verify(key) {
      const list = sheet
      const handle = list?.keys.get(key)
      if (!handle && chatVideo) return chatVideo(key)
      if (!handle || !videoFormat(handle.source.attachment)) throw changed()
      await verify(list, handle)
      current(list)
      return handle.source.attachment
    }
  })

  function current(list) {
    if (
      list !== sheet ||
      !isDeepStrictEqual(context.inspector.owner(list.root, context.routes), list.owner)
    )
      throw changed()
  }

  function snapshot(list) {
    return gallerySnapshot(context, get, list, () => sheet === list)
  }

  function read(list) {
    return async (path) => {
      current(list)
      const result = await get(path)
      current(list)
      return result
    }
  }

  async function page(list, cursor) {
    const before = await snapshot(list)
    const query = cursor ? "&before=" + cursor : ""
    const path = "workspaces/" + list.owner.workspace + "/media?limit=60" + query
    const data = await read(list)(path)
    if (!publicRow(data) || !Array.isArray(data.media) || data.media.length > 60) throw changed()
    const sources = await authorized(data.media, before, read(list))
    const after = await snapshot(list)
    current(list)
    return issue(list, data, sources, before, after)
  }

  async function verify(list, handle) {
    const { session, source, locator } = handle
    current(list)
    const rows = await snapshot(list)
    if (!sameMediaSession(session, rows.get(session.id))) throw changed()
    const records = await locateMedia(session, [source], read(list), locator)
    current(list)
    if (!records.has(source)) throw changed()
    handle.locator = records.get(source)
  }

  async function bytes(id, preview) {
    const list = sheet
    const handle = list?.keys.get(id)
    if (!handle || !eligibleMedia(handle.source.attachment, preview)) throw changed()
    await verify(list, handle)
    const pixels = await mediaBytes({
      download,
      attachment: handle.source.attachment,
      preview,
      requireCurrent: () => current(list),
      deadline: AbortSignal.timeout(preview ? 4000 : 12000)
    })
    await verify(list, handle)
    return pixels
  }

  async function tile(list, id) {
    const pixels = await decodeMediaTile(await bytes(id, true))
    current(list)
    return { ok: true, media_ready: id, pixels }
  }

  function begin(route, operation) {
    const job = { id: randomUUID(), list: sheet }
    work = job
    operation().then(
      (reply) => {
        job.reply = reply
      },
      () => {
        job.reply = { ok: false }
      }
    )
    return { route, ok: true, waiting: true, media_poll: job.id }
  }

  function open(route) {
    const denied = { route, ok: false }
    try {
      const root = first.exec(route)?.[1]
      if (root) {
        video.close()
        const owner = context.inspector.owner(root, context.routes)
        if (!validId(owner.workspace) || owner.server !== context.info.id) return denied
        ready = undefined
        sheet = {
          root,
          owner,
          cursor: sheet?.cursor ?? context.navigation.eventCursor,
          keys: new Map(),
          files: new Set(),
          cursors: new Set()
        }
        return begin(route, () => page(sheet, ""))
      }
      const match = next.exec(route)
      if (!sheet || !match) return denied
      const [, name, id] = match
      current(sheet)
      if (name === "page") {
        if (id !== work?.id || work.list !== sheet) return denied
        if (!work.reply) return { route, ok: true, waiting: true, media_poll: id }
        const { pixels, ...reply } = work.reply
        work = undefined
        if (pixels) ready = { id: reply.media_ready, pixels }
        return { route, ...reply }
      }
      if (work) return denied
      if (name === "more" && id === sheet.next?.key)
        return begin(route, () => page(sheet, sheet.next.cursor))
      if (name === "tile" && sheet.keys.has(id)) return begin(route, () => tile(sheet, id))
    } catch {
      return denied
    }
    return denied
  }

  function thumbnail(id) {
    if (!ready || ready.id !== id) throw changed()
    current(sheet)
    const result = ready.pixels
    ready = undefined
    return result
  }

  return {
    open,
    video,
    has: (id) => sheet?.keys.has(id),
    thumbnail,
    original: (id) => bytes(id, false)
  }
}
