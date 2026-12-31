import { threadBump } from "./feed-records.mjs"
import { serverId } from "./launch-fixture.mjs"

const you = { kind: "user", name: "You", handle: "user" }

export function feedFlags(enabled = true) {
  return {
    flags: [{ id: "feed", title: "Feed", description: "Activity across machines", enabled }]
  }
}

export function upstairsFeed(data, agentId) {
  const agent = {
    kind: "agent",
    handle: "lake",
    name: "Lake Studio",
    agentId,
    machineId: serverId,
    harnessId: "codex"
  }
  const root = {
    id: "lake-design",
    rootId: "lake-design",
    machineId: serverId,
    author: agent,
    text: "The new lakeside path is ready for review.",
    media: [],
    mentions: [],
    likes: [],
    createdAt: "2026-12-31T19:00:00.000Z"
  }
  const posts = [root]
  const writes = []
  const reads = []
  const state = { agent, root, posts, writes, reads, local: true, enabled: true }
  data.localFeedFlags = () => feedFlags(state.local)
  data.feed = async (method, path, body) => {
    const post = posts.find(
      (p) => path === "feed/posts/" + p.id || path === "feed/posts/" + p.id + "/like"
    )
    const thread = { rootId: root.id, bumpedAt: threadBump(posts), posts }
    if (method === "GET") {
      reads.push(path)
      if (path === "feature-flags") return { value: feedFlags(state.enabled), status: 200 }
      if (path === "feed?limit=20")
        return { value: { threads: posts.length ? [thread] : [] }, status: 200 }
      if (path === "feed/people") return { value: { people: [agent] }, status: 200 }
      if (post) return { value: thread, status: 200 }
      return { status: 404 }
    }
    writes.push({ method, path, body })
    if (method === "PUT" && post && path.endsWith("/like")) {
      post.likes = body.liked ? [you] : []
      return { value: post, status: 200 }
    }
    if (method === "DELETE" && post) {
      posts.splice(posts.indexOf(post), 1)
      return { status: 204 }
    }
    if (
      method === "POST" &&
      path === "feed/posts" &&
      body.replyToId &&
      posts.some((p) => p.id === body.replyToId)
    ) {
      const old = posts.find((p) => p.id === body.id)
      const reply = old ?? {
        id: body.id,
        rootId: root.id,
        replyToId: body.replyToId,
        text: body.text,
        author: you,
        machineId: serverId,
        media: [],
        likes: [],
        mentions: body.mentions ?? [],
        createdAt: new Date(Date.parse(root.createdAt) + posts.length * 60000).toISOString()
      }
      if (!old) posts.push(reply)
      return { status: 201, value: { post: reply, pinged: [], unknownMentions: [] } }
    }
    throw new Error("Unexpected Feed request.")
  }
  return state
}
