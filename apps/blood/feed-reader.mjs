import { hash, randomUUID } from "node:crypto"

import { feedSources } from "./feed-sources.mjs"
import { feedTimeline } from "./feed-timeline.mjs"
import { feedEnabled } from "./settings-developer.mjs"

const route = "@feed"
const failed = { route, ok: false }
const mutation = new Set(["post", "remove", "like"])
const reading = new Set(["home", "refresh", "top", "older", "previous"])
const allowed = new Set([...reading, ...mutation, "thread", "peek", "seen", "poll", "leave"])

function position(storage, info) {
  let last = 0
  let read
  const scope = hash("sha256", JSON.stringify(["feed", info?.id, info?.machineId]))
  try {
    read = storage("feed-position")
    const value = read().profile[scope]
    if (Number.isSafeInteger(value) && value > 0) last = value
  } catch {
    read = undefined
  }
  return {
    get time() {
      return last
    },
    mark(time) {
      if (last >= time) return
      last = time
      if (!read) return
      try {
        const { profile, save } = read()
        if (Number.isSafeInteger(profile[scope]) && profile[scope] > last) last = profile[scope]
        profile[scope] = last
        save()
      } catch {}
    }
  }
}

function person(value, machine, sources) {
  const local = value.machineId === machine && value.kind !== "user"
  return {
    key: hash("sha256", JSON.stringify([value.machineId, value.agentId])),
    kind: value.kind,
    handle: value.handle,
    name: value.name,
    bot: (local && value.botId) || "",
    session: (local && value.agentId) || "",
    ...(!local && sources.session(value)),
    harness: value.harnessId ?? ""
  }
}

function postRow(post, machine, sources, files = []) {
  const likes = post.likes.map((p) => (p.kind === "user" ? "You" : p.name))
  return {
    key: post.id,
    ...sources.location(post),
    parent: post.replyToId ?? "",
    at_ms: Date.parse(post.createdAt),
    author: person(post.author, machine, sources),
    content: post.text,
    mentions: post.mentions.map((p) => person(p, machine, sources)),
    liked: post.likes.some((p) => p.kind === "user"),
    likes: likes.length,
    liked_by:
      likes.length > 8
        ? likes.slice(0, 8).join(", ") + " and " + (likes.length - 8) + " more"
        : likes.join(", "),
    files
  }
}

export function feedReader({ get, write, storage, info, files, peers = () => [] }) {
  const machine = info?.id
  const sources = feedSources({ get, write, machine, files }, peers)
  const { media } = sources
  const feed = feedTimeline(get, sources.history)
  let seen
  let offered = 0
  let operation
  let people = new Map()
  let rosters = []

  function clear() {
    sources.clear()
    feed.reset()
    people.clear()
    rosters = []
    offered = 0
  }

  const sizes = new WeakMap()
  function bytes(post) {
    if (sizes.has(post)) return sizes.get(post)
    const base = Buffer.byteLength(JSON.stringify(postRow(post, machine, sources)))
    const total = post.media.reduce(
      (sum, file) => sum + 256 + Buffer.byteLength(JSON.stringify(file.name)),
      base + 1
    )
    sizes.set(post, total)
    return total
  }

  function render(task, notice) {
    const { items, groups, ...view } = feed.visible(task, bytes)
    const handles = sources.offer(items)
    offered = feed.latest()
    const page = {
      ...view,
      latest_ms: offered,
      last_seen: seen.time,
      notice,
      writable: !!write,
      ...sources.heading(),
      groups: groups.map(({ posts, ...group }) => ({
        ...group,
        posts: posts.map((item) => postRow(item, machine, sources, handles.get(item.id)))
      })),
      people: [...people.values()].map((p) => person(p, machine, sources))
    }
    if (Buffer.byteLength(JSON.stringify(page)) >= 940000) throw new Error("Feed view too large")
    return { route, ok: true, feed: page }
  }

  async function directory() {
    if (!write) return
    const rows = await sources.directory()
    const choices = new Map()
    let remaining = 250000
    for (const item of rows) {
      const row = person(item, machine, sources)
      remaining -= Buffer.byteLength(JSON.stringify(row)) + 1
      if (remaining < 0) break
      choices.set(row.key, item)
    }
    people = choices
  }

  async function run(input) {
    const { task, post } = input
    if (task === "leave") {
      sources.clearMedia()
      feed.leave()
      return { route, ok: true }
    }
    if (mutation.has(task) && !write) return failed
    if (!(await feedEnabled(get))) {
      clear()
      return { route, ok: false, reason: "disabled" }
    }
    seen ??= position(storage, info)
    if (task === "seen") {
      if (!input.seen || input.seen !== offered) return failed
      seen.mark(offered)
      return { route, ok: true }
    }
    if (task === "peek") {
      const time = await feed.peek()
      return { route, ok: true, feed_unread: time > seen.time }
    }
    let notice = ""
    if (mutation.has(task)) {
      const target = post ? feed.lookup(post) : undefined
      if (task === "post" && feed.root && !target) return failed
      const result = await sources.change(input, target, people)
      if (result.saved) sizes.delete(target)
      feed.apply(result)
      notice = result.notice
    } else if (task === "thread") {
      await feed.open(post)
    } else if (reading.has(task)) {
      await feed.load(task, input.stay === true)
      const active = sources.history.available()
      if (
        task === "home" ||
        (task === "refresh" && !people.size) ||
        active.length !== rosters.length ||
        active.some((source, index) => source !== rosters[index])
      ) {
        await directory().catch(() => people.clear())
        rosters = active
      }
    } else return failed
    if (!(await feedEnabled(get))) {
      clear()
      return { route, ok: false, reason: "disabled" }
    }
    return render(task, notice)
  }

  function request(line) {
    if (
      typeof line !== "string" ||
      !line.startsWith(route + ":") ||
      Buffer.byteLength(line) > 65536
    )
      return failed
    let input
    try {
      input = JSON.parse(line.slice(route.length + 1))
    } catch {
      return failed
    }
    if (!allowed.has(input?.task)) return failed
    if (input.task === "poll") {
      if (!operation || input.ticket !== operation.ticket) return failed
      if (!operation.result) return operation.wait
      const { result } = operation
      operation = undefined
      return result
    }
    if (operation) return failed
    const ticket = randomUUID()
    const wait = { route, ok: true, waiting: true, ticket }
    operation = { ticket, wait }
    run(input).then(
      (result) => {
        operation.result = result
      },
      () => {
        operation.result = {
          ...failed,
          reason: mutation.has(input.task) ? "unconfirmed" : "unavailable"
        }
      }
    )
    return wait
  }
  return { request, media }
}
