import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { feedPeople, feedPost, feedThread, sameFeedPerson } from "./feed-records.mjs"
import { validId } from "./records.mjs"
import { feedEnabled } from "./settings-developer.mjs"
import { fileType } from "./upload-rules.mjs"

const mentionPattern = /(?<![\p{L}\p{N}_/@.])@([\p{L}\p{N}][\p{L}\p{N}_-]*)/gu
const imageOrVideo = /^(?:image|video)\//

export function feedLikePath(path, body) {
  return (
    /^feed\/posts\/[a-z0-9_-]{1,128}\/like$/i.test(path) &&
    (body === '{"liked":true}' || body === '{"liked":false}')
  )
}

export function feedMutation(method, path, body) {
  if (method === "DELETE" && /^feed\/posts\/[a-z0-9_-]{1,128}$/i.test(path) && body === undefined)
    return { status: 204, payload: {} }
  const encoded = JSON.stringify(body)
  if (method === "PUT" && feedLikePath(path, encoded)) return { status: 200 }
  if (
    method === "POST" &&
    path === "feed/posts" &&
    body &&
    validId(body.id) &&
    (body.replyToId === undefined || validId(body.replyToId)) &&
    Array.isArray(body.media) &&
    body.media.length <= 4 &&
    body.media.every((item) => validId(item?.fileId) && Object.keys(item).length === 1) &&
    isDeepStrictEqual(feedPeople({ people: body.mentions }).people, body.mentions) &&
    validText(body.text, body.media) &&
    Object.keys(body).every((k) => ["text", "id", "replyToId", "media", "mentions"].includes(k))
  )
    return { status: 201 }
  throw new Error("Invalid Feed operation")
}

function check(valid) {
  if (!valid) throw new Error("The post changed")
}

export function samePost(a, b) {
  return !!a && !!b && isDeepStrictEqual({ ...a, likes: [] }, { ...b, likes: [] })
}

function validText(text, media) {
  return (
    typeof text === "string" &&
    text.trim() === text &&
    (text.length > 0 || media.length > 0) &&
    Array.from(text).length <= 280 &&
    !/(?!\r\n|[\n\t])[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(text)
  )
}

function selectedPeople(text, choices, people) {
  const handles = new Set(
    Array.from(text.matchAll(mentionPattern), ([, handle]) => handle.toLowerCase())
  )
  check(Array.isArray(choices) && choices.length <= handles.size)
  return choices.map((key) => {
    const person = people.get(key)
    check(person && handles.delete(person.handle.toLowerCase()))
    return person
  })
}

function matchesSubmission(post, body, machine, references) {
  return (
    post.id === body.id &&
    post.machineId === machine &&
    post.author.kind === "user" &&
    post.replyToId === body.replyToId &&
    post.text === body.text &&
    body.mentions.every((chosen) =>
      post.mentions.some((person) => sameFeedPerson(chosen, person))
    ) &&
    post.media.length === references.length &&
    post.media.every((item, i) =>
      ["fileId", "name", "mimeType", "sha256", "sizeBytes"].every(
        (key) => item[key] === references[i][key]
      )
    )
  )
}

export function feedActions({ get, write, files, machine }) {
  const attempts = new Map()
  async function fresh(post) {
    const thread = feedThread(await get("feed/posts/" + post.id))
    const current = thread.posts.find((item) => item.id === post.id)
    check(samePost(current, post))
    return current
  }

  async function validate(post, mentions = []) {
    if (post) await fresh(post)
    if (mentions.length) {
      const { people } = feedPeople(await get("feed/people"))
      for (const chosen of mentions)
        check(people.some((person) => isDeepStrictEqual(person, chosen)))
    }
    check(await feedEnabled(get))
  }

  async function send(input, parent, people) {
    const text = input.text.trim()
    const attachments = input.attachments ?? []
    check(Array.isArray(attachments) && attachments.length <= 4 && validText(text, attachments))
    const mentions = selectedPeople(text, input.mentions ?? [], people)
    const key = parent?.id ?? ""
    const draft = { text, attachments, mentions }
    let attempt = attempts.get(key)
    if (!isDeepStrictEqual(draft, attempt?.draft)) {
      attempt = { id: randomUUID(), draft }
      attempts.set(key, attempt)
    }
    const { id } = attempt
    await validate(parent, mentions)
    const references = []
    if (attachments.length) {
      check(
        files.valid(attachments) &&
          files.uploadNames(attachments).every((name) => imageOrVideo.test(fileType(name)))
      )
      const uploaded = await files.upload(attachments)
      check(uploaded.length === attachments.length)
      for (const [index, item] of uploaded.entries()) {
        check(imageOrVideo.test(item.mimeType) && validId(item.fileId))
        references.push({ ...item, sha256: files.draft(attachments[index]).sha256 })
      }
    }
    const body = {
      id,
      text,
      ...(parent ? { replyToId: parent.id } : {}),
      media: references.map(({ fileId }) => ({ fileId })),
      mentions
    }
    const receipt = await write(
      "POST",
      "feed/posts",
      body,
      async () => {
        await validate(parent, mentions)
        if (attachments.length) check(files.valid(attachments))
      },
      "feed"
    )
    const post = feedPost(receipt.post)
    check(matchesSubmission(post, body, machine, references))
    const thread = feedThread(await get("feed/posts/" + id))
    const stored = thread.posts.find((item) => item.id === id)
    check(
      stored &&
        stored.rootId === (parent?.rootId ?? id) &&
        matchesSubmission(stored, body, machine, references)
    )
    attempts.delete(key)
    const unknown = Array.from(text.matchAll(mentionPattern), (m) => m[1]).filter(
      (handle) => !stored.mentions.some((p) => p.handle.toLowerCase() === handle.toLowerCase())
    )
    return {
      thread,
      notice: unknown.length
        ? "No match for " + [...new Set(unknown)].map((name) => "@" + name).join(", ")
        : ""
    }
  }

  async function change(input, post, people) {
    check(typeof write === "function")
    if (input.task === "post") return send(input, post, people)
    check(post)
    const path = "feed/posts/" + post.id
    if (input.task === "remove") {
      check(input.confirmed === true)
      await write("DELETE", path, undefined, () => validate(post), "feed")
      return { removed: post }
    }

    const { liked } = input
    check(input.task === "like" && typeof liked === "boolean")
    const saved = feedPost(
      await write("PUT", path + "/like", { liked }, () => validate(post), "feed")
    )
    check(samePost(saved, post) && saved.likes.some((person) => person.kind === "user") === liked)
    return { saved }
  }

  return { change, clear: () => attempts.clear() }
}
