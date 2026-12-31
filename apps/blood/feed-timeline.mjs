import { samePost } from "./feed-actions.mjs"
import { feedPage, feedThread } from "./feed-records.mjs"
import { FeedUnavailable } from "./feed-replicas.mjs"
import { feedWindow } from "./feed-window.mjs"

const batch = 20

function replace(threads, inserts, inView) {
  const byId = new Map(threads.map((thread) => [thread.rootId, thread]))
  const active = new Map(inserts.map((thread) => [thread.rootId, thread]))
  const oldest = inserts.at(-1)?.bumpedAt
  for (const [key, prior] of byId) {
    if (!active.has(key) && (!inView || prior.bumpedAt < oldest)) active.set(key, prior)
  }
  return [...active.values()]
}

function index(threads, previous, removed) {
  const posts = new Map()
  for (const thread of threads) {
    for (const item of thread.posts) {
      if (
        removed.has(item.id) ||
        posts.has(item.id) ||
        (previous.has(item.id) && !samePost(previous.get(item.id), item))
      )
        throw new Error("Inconsistent Feed posts")
      posts.set(item.id, item)
    }
  }
  return posts
}

export function feedTimeline(get, fleet) {
  let history = []
  let loaded = []
  let known = new Map()
  let displayed = new Set()
  let focus
  let before
  let pending = new Set()
  const removed = new Set()
  const timeline = feedWindow()
  const detail = feedWindow()
  let length = batch
  let tail = 60

  function reset() {
    history = []
    loaded = []
    displayed.clear()
    pending.clear()
    removed.clear()
    timeline.reset()
    detail.reset()
    known.clear()
    focus = undefined
    before = undefined
    length = batch
    tail = 60
  }

  function lookup(key) {
    const post = known.get(key)
    if (!post || !displayed.has(key)) throw new Error("This post is no longer visible")
    return post
  }

  function commit(rows, next, stay) {
    const merged = index(rows, known, removed)
    const active = new Set(rows.map((thread) => thread.rootId))
    if (stay && loaded.length) {
      const ids = new Set(loaded)
      for (const item of rows) {
        const old = history.find((thread) => thread.rootId === item.rootId)
        if (!ids.has(item.rootId) || (old && item.bumpedAt > old.bumpedAt)) pending.add(item.rootId)
      }
      loaded = loaded.filter((key) => active.has(key))
      pending = new Set([...pending].filter((key) => active.has(key)))
    } else {
      loaded = Array.from(active)
      pending.clear()
    }
    if (!loaded.length && rows.length) {
      loaded = Array.from(active)
      pending.clear()
    }
    history = rows
    before = next
    known = merged
  }

  async function load(task, stay) {
    const view = focus ? detail : timeline
    if (task === "previous") {
      if (!view.newer) throw new Error("No newer posts")
      return
    }
    if (task === "older" && view.older) return
    if (task === "top" && history.length) {
      timeline.reset()
      commit(history, before, false)
      focus = undefined
      return
    }
    if (task === "older" && focus) {
      tail += 60
      return
    }
    if (fleet?.active && !(focus && task === "refresh")) {
      const older = task === "older"
      if (older && !before) throw new Error("No more posts")
      const target = length + (older ? batch : 0)
      const existing = new Set(history.map((row) => row.rootId))
      const keep = stay || timeline.newer
      const result = await fleet.refresh(target, older, false, keep ? existing : undefined)
      commit(result.threads, result.more, older || stay || timeline.newer)
      if (older) {
        for (const thread of result.threads) {
          if (existing.has(thread.rootId) || loaded.includes(thread.rootId)) continue
          loaded.push(thread.rootId)
          pending.delete(thread.rootId)
        }
      }
      length = Math.max(result.threads.length, target)
      focus = undefined
      return
    }
    if (task === "older") {
      if (!before) throw new Error("No more posts")
      const page = await fetchPage(before)
      const existing = new Set(history.map((t) => t.rootId))
      if (page.threads.some((t) => existing.has(t.rootId))) throw new Error("Feed cursor changed")
      const appended = page.threads.map((t) => t.rootId)
      commit(history.concat(page.threads), page.next, true)
      loaded.push(...appended)
      for (const key of appended) pending.delete(key)
      length += batch
      return
    }
    if (focus && task === "refresh") {
      try {
        await open(focus.rootId, false)
      } catch (error) {
        if (error instanceof FeedUnavailable) {
          const selected = focus.rootId
          await load("home", stay)
          if (known.has(selected)) await open(selected)
          return
        }
        if (error?.status !== 404) throw error
        remove(focus.posts[0])
      }
      return
    }
    const newest = await fetchPage()
    let { threads, next } = newest
    while (next && threads.length < Math.min(length, 200)) {
      const page = await fetchPage(next)
      threads = threads.concat(page.threads)
      next = page.next
    }
    if (next && length > 200) {
      threads = replace(history, threads, true)
      next = before
    }
    commit(threads, next, stay || timeline.newer)
    focus = undefined
  }

  async function fetchPage(cursor) {
    const path = "feed?limit=20" + (cursor ? "&before=" + encodeURIComponent(cursor) : "")
    const page = feedPage(await get(path))
    if (cursor && page.threads.some((row) => row.bumpedAt >= cursor))
      throw new Error("Invalid Feed cursor")
    return page
  }

  async function open(key, first = true) {
    const expected = first ? lookup(key) : focus.posts[0]
    let row
    if (fleet?.tracking) row = await fleet.open(expected)
    else row = feedThread(await get("feed/posts/" + key))
    if (
      !samePost(
        row.posts.find((item) => item.id === key),
        expected
      )
    )
      throw new Error("The thread changed")
    update(row)
    focus = row
    if (first) {
      detail.reset()
      tail = 60
    }
  }

  function update(row) {
    const prior = history.find((thread) => thread.rootId === row.rootId)
    const rows = prior
      ? history.map((thread) => (thread === prior ? row : thread))
      : [row, ...history]
    known = index(rows, known, removed)
    history = rows
    if (!prior) loaded.unshift(row.rootId)
    if (focus?.rootId === row.rootId) focus = row
  }

  function remove(post) {
    const thread = history.find((item) => item.rootId === post.rootId)
    removed.add(post.id)
    known.delete(post.id)
    if (post.rootId === post.id) {
      for (const item of thread.posts) {
        known.delete(item.id)
        removed.add(item.id)
      }
      if (focus === thread) focus = undefined
      history = history.filter((item) => item !== thread)
      loaded = loaded.filter((key) => key !== post.id)
      pending.delete(post.id)
    } else {
      thread.posts = thread.posts.filter((item) => item.id !== post.id)
    }
  }

  function apply(result) {
    if (result.removed) remove(result.removed)
    if (result.saved) known.get(result.saved.id).likes = result.saved.likes
    if (result.thread) {
      if (!known.has(result.thread.rootId)) timeline.reset()
      detail.reset()
      update(result.thread)
    }
  }

  function visible(task, bytes) {
    const byId = new Map(history.map((row) => [row.rootId, row]))
    const rows = focus ? [focus] : loaded.map((key) => byId.get(key))
    const candidates = rows.map(({ posts, rootId }) => {
      const replies = posts.slice(1)
      return {
        root: rootId,
        total: posts.length,
        posts: [posts[0], ...replies.slice(focus ? -tail : -2)]
      }
    })
    const { selected: groups, ...page } = focus
      ? detail.thread(task, candidates[0], bytes)
      : timeline.timeline(task, candidates, bytes, !!before)
    const items = groups.flatMap((row) => row.posts)
    displayed = new Set(items.map((post) => post.id))
    return {
      groups,
      items,
      thread: focus?.rootId ?? "",
      new_count: pending.size,
      ...page
    }
  }

  function latest() {
    let time = 0
    for (const post of known.values()) {
      if (post.author.kind !== "user") time = Math.max(time, Date.parse(post.createdAt))
    }
    return time
  }

  return {
    load,
    open,
    apply,
    lookup,
    visible,
    leave: () => displayed.clear(),
    latest,
    reset,
    get root() {
      return focus?.rootId ?? ""
    },
    async peek() {
      if (fleet?.active) return fleet.peek()
      const page = await fetchPage()
      let time = 0
      for (const { posts } of page.threads)
        for (const post of posts)
          if (post.author.kind !== "user") time = Math.max(time, Date.parse(post.createdAt))
      return time
    }
  }
}
