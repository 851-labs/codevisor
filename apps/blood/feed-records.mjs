import { timestamp, validId } from "./records.mjs"

const pageLimit = 20
const textLimit = 280
const mediaLimit = 4
const uploadLimit = 500 * 1024 * 1024
const handlePattern = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u
const mediaType = /^(?:image|video)\/[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]{0,126}$/

export function feedPerson(value) {
  record(value)
  const { kind, handle, name } = value
  ensure(typeof handle === "string" && handlePattern.test(handle))
  ensure(label(name))

  if (kind === "user") {
    ensure(handle === "user")
    for (const key of ["agentId", "machineId", "botId", "harnessId"])
      ensure(!Object.hasOwn(value, key))
    return { kind, handle, name }
  }

  ensure(kind === "agent" || kind === "bot")
  const { agentId, machineId } = value
  ensure(validId(agentId) && validId(machineId))
  const person = { kind, handle, name, agentId, machineId }
  if (Object.hasOwn(value, "botId")) {
    ensure(kind === "bot" && validId(value.botId))
    person.botId = value.botId
  }
  if (Object.hasOwn(value, "harnessId")) {
    ensure(validId(value.harnessId))
    person.harnessId = value.harnessId
  }
  return person
}

export function sameFeedPerson(a, b) {
  return identity(feedPerson(a)) === identity(feedPerson(b))
}

export function feedPeople(value) {
  record(value)
  return { people: distinctPeople(value.people) }
}

export function feedPost(value) {
  record(value)
  const { id, rootId, replyToId, machineId, text, createdAt } = value
  ensure(validId(id) && validId(rootId) && validId(machineId))
  if (id === rootId) ensure(!Object.hasOwn(value, "replyToId"))
  else ensure(validId(replyToId) && replyToId !== id)
  ensure(utc(createdAt))

  const author = feedPerson(value.author)
  ensure(author.kind === "user" || author.machineId === machineId)
  const media = postMedia(value.media)
  ensure(validText(text, media))
  const mentions = distinctPeople(value.mentions)
  const likes = distinctPeople(value.likes)
  return {
    id,
    rootId,
    ...(id === rootId ? {} : { replyToId }),
    machineId,
    author,
    text,
    media,
    mentions,
    likes,
    createdAt
  }
}

export function feedThread(value) {
  return readThread(value, new Map())
}

export function feedPage(value) {
  record(value)
  ensure(Array.isArray(value.threads) && value.threads.length <= pageLimit)
  const roots = new Map()
  const threads = []
  for (const item of value.threads) {
    const thread = readThread(item, roots)
    if (threads.length) ensure(newerThread(threads.at(-1), thread))
    threads.push(thread)
  }

  if (!Object.hasOwn(value, "next")) return { threads }
  ensure(utc(value.next) && value.next === threads.at(-1)?.bumpedAt)
  return { threads, next: value.next }
}

function ensure(valid) {
  if (!valid) throw new Error("Invalid feed record")
}

function record(value) {
  ensure(value !== null && typeof value === "object" && !Array.isArray(value))
  const prototype = Object.getPrototypeOf(value)
  ensure(prototype === Object.prototype || prototype === null)
}

function utc(value) {
  return timestamp(value) && value[10] === "T" && value.endsWith("Z")
}

function label(value) {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)
  )
}

function identity(person) {
  if (person.kind === "user") return "user"
  return person.machineId + ":" + person.agentId
}

function distinctPeople(values) {
  ensure(Array.isArray(values))
  if (!values.length) return []
  const people = new Map()
  for (const value of values) {
    const person = feedPerson(value)
    const key = identity(person)
    if (!people.has(key)) people.set(key, person)
  }
  return [...people.values()]
}

function validText(text, media) {
  return (
    typeof text === "string" &&
    text.length <= textLimit * 2 &&
    text === text.trim() &&
    (text !== "" || media.length > 0) &&
    !/(?!\r\n|[\n\t])[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(text) &&
    Array.from(text).length <= textLimit
  )
}

function postMedia(values) {
  ensure(Array.isArray(values) && values.length <= mediaLimit)
  if (!values.length) return []
  const media = Array.from(values, feedMedia)
  ensure(new Set(media.map((item) => item.fileId)).size === media.length)
  return media
}

function feedMedia(value) {
  record(value)
  const { fileId, name, mimeType, sizeBytes, sha256 } = value
  ensure(validId(fileId))
  ensure(label(name) && name !== "." && name !== ".." && !/[/\\:]/u.test(name))
  ensure(typeof mimeType === "string" && mediaType.test(mimeType))
  ensure(Number.isSafeInteger(sizeBytes) && sizeBytes > 0 && sizeBytes <= uploadLimit)
  ensure(typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256))
  return { fileId, name, mimeType, sizeBytes, sha256 }
}

function readThread(value, roots) {
  record(value)
  const { rootId, bumpedAt } = value
  ensure(validId(rootId) && utc(bumpedAt))
  ensure(Array.isArray(value.posts) && value.posts.length > 0)

  const posts = []
  for (const item of value.posts) {
    const post = feedPost(item)
    ensure(post.rootId === rootId)
    if (posts.length) ensure(olderPost(posts.at(-1), post))
    else ensure(post.id === rootId)
    indexPost(roots, post)
    posts.push(post)
  }

  ensure(bumpedAt === threadBump(posts))
  return { rootId, bumpedAt, posts }
}

function indexPost(roots, { id, rootId, replyToId }) {
  ensure(!roots.has(id))
  roots.set(id, rootId)
  if (replyToId === undefined) return
  if (roots.has(replyToId)) ensure(roots.get(replyToId) === rootId)
  else roots.set(replyToId, rootId)
}

function olderPost(left, right) {
  if (left.createdAt === right.createdAt) return left.id < right.id
  return left.createdAt < right.createdAt
}

export function threadBump(posts) {
  let bumpedAt = posts[0].createdAt
  let askedAt
  for (const post of posts) {
    if (post.author.kind === "user") askedAt ??= post.createdAt
    else if (askedAt !== undefined && askedAt < post.createdAt) bumpedAt = post.createdAt
  }
  return bumpedAt
}

function newerThread(left, right) {
  if (left.bumpedAt === right.bumpedAt) return left.rootId > right.rootId
  return left.bumpedAt > right.bumpedAt
}
