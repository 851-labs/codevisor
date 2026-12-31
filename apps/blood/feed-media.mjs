import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { feedPost, feedThread } from "./feed-records.mjs"
import { eligibleMedia } from "./media-bytes.mjs"
import { videoFormat } from "./media-video.mjs"
import { feedEnabled } from "./settings-developer.mjs"
import { validAttachments } from "./upload-rules.mjs"

const thumbnailBytes = 4 * 1024 * 1024

export function feedMedia(get) {
  let active = new Map()
  const handles = new Map()

  function offer(posts) {
    const previous = active
    clear()
    const files = new Map()
    const next = new Map()
    for (const value of posts) {
      const post = withoutLikes(feedPost(value))
      if (next.has(post.id)) throw unavailable()
      const entry = project(post, previous.get(post.id))
      next.set(post.id, entry)
      files.set(
        post.id,
        entry.files.map((file) => ({ ...file }))
      )
    }

    active = next
    for (const entry of active.values()) {
      for (const handle of entry.handles) handles.set(handle.token, handle)
    }
    return files
  }

  function clear() {
    active = new Map()
    handles.clear()
  }

  function lookup(token, thumbnail = false) {
    const handle = handles.get(token)
    if (!handle) return undefined
    const { identity, post } = handle
    if (thumbnail && !canThumbnail(identity)) return undefined

    function requireCurrent() {
      if (handles.get(token) !== handle) throw unavailable()
    }

    async function checkFlag() {
      requireCurrent()
      const enabled = await feedEnabled(get).catch(() => false)
      if (enabled) return
      requireCurrent()
      clear()
      throw unavailable()
    }

    async function verify() {
      await checkFlag()
      requireCurrent()
      const matches = await matchesPost(get, post).catch(() => false)
      requireCurrent()
      if (!matches) {
        revoke(post.id)
        throw unavailable()
      }

      await checkFlag()
      requireCurrent()
      return true
    }

    return { identity, requireCurrent, verify }
  }

  function revoke(id) {
    for (const { token } of active.get(id).handles) handles.delete(token)
    active.delete(id)
  }

  return { offer, lookup, clear, has: (token) => handles.has(token) }
}

function unavailable() {
  return new Error("Feed attachment unavailable")
}

function withoutLikes(post) {
  return { ...post, likes: [] }
}

async function matchesPost(get, post) {
  const thread = feedThread(await get("feed/posts/" + post.id))
  const current = thread.posts.find((item) => item.id === post.id)
  return current && isDeepStrictEqual(withoutLikes(current), post)
}

function canThumbnail(identity) {
  return identity.kind === "image" && identity.sizeBytes <= thumbnailBytes
}

function project(post, previous) {
  if (isDeepStrictEqual(previous?.post, post)) return previous
  const handles = []
  const files = post.media.map((media, index) => {
    const name = publicName(media.name, post.media)
    const file = { id: "file-" + index, name, image: false }
    const identity = uploadIdentity(media)
    if (!identity) return file

    file.image = eligibleMedia(identity, false)
    const format = videoFormat(identity)
    if (!file.image && !format) return file
    if (format) {
      file.video_format = format
      file.video_size = identity.sizeBytes
    }
    file.preview = randomUUID()
    handles.push({ token: file.preview, identity, post })
    return file
  })
  return { post, files, handles }
}

function publicName(name, media) {
  const lower = name.toLowerCase()
  if (media.some(({ fileId }) => lower.includes(fileId.toLowerCase()))) return "Attachment"
  return name
}

function uploadIdentity(media) {
  const kind = media.mimeType.startsWith("image/") ? "image" : "file"
  const identity = { ...media, kind }
  if (!validAttachments([identity])) return undefined
  return Object.freeze(identity)
}
