import { samePost } from "./feed-actions.mjs"
import { feedPage, feedThread, threadBump } from "./feed-records.mjs"

export class FeedUnavailable extends Error {}

const pageSize = 20
const catchUp = 10

function check(value) {
  if (!value) throw new Error("Feed history changed")
}

function compare(a, b) {
  return Number(a > b) - Number(a < b)
}

async function page(source, before) {
  const suffix = before ? "&before=" + encodeURIComponent(before) : ""
  const batch = feedPage(await source.get("feed?limit=20" + suffix))
  if (before) check(batch.threads.every((thread) => thread.bumpedAt < before))
  return batch
}

export async function feedReplica(source, previous, more = false) {
  check(!previous || previous.source === source)
  const initial = previous?.threads ?? new Map()
  if (more && previous && !previous.next) return previous
  const start = more ? previous?.next : undefined
  let next = start
  let covered
  const incoming = new Map()
  for (let read = 0; read < catchUp; read++) {
    const batch = await page(source, next)
    for (const thread of batch.threads) {
      check(!incoming.has(thread.rootId))
      incoming.set(thread.rootId, thread)
    }
    covered = batch.next
    next = batch.next
    if (more || !previous || !next) break
    if (previous.next && next <= previous.next) break
    if (batch.threads.some((row) => initial.has(row.rootId))) {
      next = previous.next
      break
    }
  }
  const threads = new Map(initial)
  for (const [id, thread] of threads) {
    if (start && thread.bumpedAt >= start) continue
    if (covered && thread.bumpedAt < covered) continue
    if (!incoming.has(id)) threads.delete(id)
  }
  for (const [id, thread] of incoming) threads.set(id, thread)
  return { source, threads, next }
}

function orderedPosts(posts) {
  return posts.toSorted((a, b) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id))
}

export function mergeFeeds(replicas, removed, limit, retained) {
  const rows = new Map()
  const owners = new Map()
  const entries = new Map()
  const machines = new Set()
  let oldest = ""
  for (const { source, threads, next } of replicas) {
    check(!machines.has(source.machine))
    machines.add(source.machine)
    if (next && next > oldest) oldest = next
    for (const { rootId, posts } of threads.values()) {
      if (removed.has(rootId)) continue
      for (const post of posts) {
        if (removed.has(post.id)) continue
        const existing = entries.get(post.id)
        if (existing) {
          check(samePost(existing, post))
          const holders = owners.get(post.id)
          check(!holders.includes(source))
          holders.push(source)
        } else {
          entries.set(post.id, post)
          owners.set(post.id, [source])
          if (!rows.has(rootId)) rows.set(rootId, [])
          rows.get(rootId).push(post)
        }
      }
    }
  }
  const ordered = []
  for (const [rootId, values] of rows) {
    const posts = orderedPosts(values)
    const bumpedAt = threadBump(posts)
    if (bumpedAt < oldest) continue
    for (const post of posts) {
      if (post.replyToId && entries.has(post.replyToId))
        check(entries.get(post.replyToId).rootId === rootId)
    }
    ordered.push(feedThread({ rootId, posts, bumpedAt }))
  }
  const threads = ordered
    .toSorted((a, b) => compare(b.bumpedAt, a.bumpedAt) || compare(b.rootId, a.rootId))
    .filter((item, index) => index < limit || retained?.has(item.rootId))
  const visible = new Map()
  for (const thread of threads) {
    for (const post of thread.posts) visible.set(post.id, owners.get(post.id))
  }
  return { threads, holders: visible, more: !!oldest || ordered.length > threads.length }
}

export function feedReplicas(local, connected) {
  let replicas = new Map()
  let holders = new Map()
  const deleted = new Set()
  function sources() {
    return [local, ...connected()]
  }

  async function refresh(limit, more = false, peek = false, retained) {
    const candidates = sources()
    const known = new Set()
    for (const source of candidates) {
      check(!known.has(source.machine))
      known.add(source.machine)
    }
    const requests = candidates.map(async (source) => {
      const old = peek ? undefined : replicas.get(source)
      if (source !== local) await source.verify()
      return feedReplica(source, old, more)
    })
    const replies = await Promise.allSettled(requests)
    const ready = replies.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
    check(ready.length)
    const next = mergeFeeds(ready, deleted, limit, retained)
    if (!peek) {
      replicas = new Map(ready.map((item) => [item.source, item]))
      holders = next.holders
    }
    return { threads: next.threads, more: next.more }
  }

  function holding(post) {
    const active = sources()
    const list = holders.get(post.id)?.filter((target) => active.includes(target)) ?? []
    check(list.length)
    return list
  }

  function destination(post, preferAuthor = false) {
    if (!post) return local
    const available = holding(post)
    if (preferAuthor) {
      const origin = post.author.machineId ?? post.machineId
      return available.find((source) => source.machine === origin) ?? available[0]
    }
    return available[0]
  }

  function mergeDetail(rootId, replacements) {
    const next = new Map(replicas)
    for (const [source, thread] of replacements) {
      const before = next.get(source)
      const threads = new Map(before?.threads)
      if (thread) {
        check(thread.rootId === rootId)
        threads.set(rootId, thread)
      } else threads.delete(rootId)
      next.set(source, { ...before, source, threads })
    }
    const rows = []
    for (const { source, threads } of next.values()) {
      if (threads.has(rootId))
        rows.push({ source, threads: new Map([[rootId, threads.get(rootId)]]) })
    }
    const result = mergeFeeds(rows, deleted, 1)
    for (const entry of replicas.values()) {
      for (const item of entry.threads.get(rootId)?.posts ?? []) holders.delete(item.id)
    }
    for (const [id, list] of result.holders) holders.set(id, list)
    replicas = next
    return result.threads[0]
  }

  async function open(post) {
    const previous = holders.get(post.id) ?? []
    check(previous.length)
    const current = sources()
    if (previous.some((source) => !current.includes(source)))
      throw new FeedUnavailable("Feed connection unavailable")
    const requests = previous.map(async (source) => {
      try {
        const thread = feedThread(await source.get("feed/posts/" + post.id))
        check(
          samePost(
            thread.posts.find((row) => row.id === post.id),
            post
          )
        )
        return [source, thread]
      } catch (error) {
        if (error?.status === 404) return [source, undefined]
        throw error
      }
    })
    const replies = await Promise.all(requests)
    const merged = mergeDetail(post.rootId, new Map(replies))
    if (!merged) throw Object.assign(new Error("Post unavailable"), { status: 404 })
    return merged
  }

  function save(source, result) {
    if (result.removed) {
      deleted.add(result.removed.id)
      holders.delete(result.removed.id)
    } else if (result.thread) {
      result.thread = mergeDetail(result.thread.rootId, new Map([[source, result.thread]]))
      check(result.thread)
    } else if (result.saved) {
      for (const origin of holders.get(result.saved.id) ?? []) {
        const thread = replicas.get(origin)?.threads.get(result.saved.rootId)
        const post = thread?.posts.find((row) => row.id === result.saved.id)
        if (post) post.likes = result.saved.likes
      }
    }
  }

  return {
    refresh,
    destination,
    open,
    save,
    get tracking() {
      return replicas.size > 0
    },
    get active() {
      return replicas.size > 0 || connected().length > 0
    },
    available: () => [...replicas.keys()],
    clear() {
      replicas.clear()
      holders.clear()
      deleted.clear()
    },
    async peek() {
      const { threads } = await refresh(pageSize, false, true)
      let latest = 0
      for (const { posts } of threads) {
        for (const post of posts)
          if (post.author.kind !== "user") latest = Math.max(latest, Date.parse(post.createdAt))
      }
      return latest
    }
  }
}
