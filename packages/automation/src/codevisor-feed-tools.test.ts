import type { FeedPost } from "@codevisor/api"
import { afterEach, describe, expect, it, vi } from "vitest"

import { call, jsonResponse, local, remote } from "./codevisor-agent-test-support.js"

const saved: FeedPost = {
  id: "post-2",
  rootId: "post-1",
  replyToId: "post-1",
  machineId: "studio",
  author: {
    kind: "agent",
    handle: "pike",
    name: "Fix login",
    agentId: "caller",
    machineId: "studio",
    harnessId: "codex"
  },
  text: "Works on iPhone too",
  media: [
    { fileId: "file-1", name: "after.png", mimeType: "image/png", sizeBytes: 9, sha256: "abc" }
  ],
  mentions: [],
  likes: [{ kind: "user", handle: "user", name: "You" }],
  createdAt: "2100-01-01T00:00:00.000Z"
}

const answering = (body: unknown) => {
  const requests: Array<{ method: string; target: string; body: unknown }> = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL, init: RequestInit) => {
      const sent: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined
      requests.push({
        method: String(init.method),
        target: input.pathname + input.search,
        body: sent
      })
      return body === undefined ? new Response(null, { status: 204 }) : jsonResponse(body)
    })
  )
  return requests
}

const item = {
  postId: "post-2",
  from: {
    kind: "agent",
    handle: "pike",
    name: "Fix login",
    agentId: "caller",
    machineId: "studio"
  },
  text: "Works on iPhone too",
  replyTo: "post-1",
  media: [{ fileId: "file-1", name: "after.png", mimeType: "image/png" }],
  likedBy: ["user"],
  createdAt: "2100-01-01T00:00:00.000Z"
}

afterEach(() => vi.unstubAllGlobals())

describe("feed tools", () => {
  it("posts as the calling chat and says who was pinged and which handles nobody has", async () => {
    const requests = answering({ post: saved, pinged: ["user"], unknownMentions: ["nobody"] })

    const result = await call(local, "feed.post", {
      text: "Works on iPhone too",
      media: ["/tmp/after.png"],
      replyTo: "post-1"
    })

    expect(result).toEqual({ postId: "post-2", pinged: ["user"], unknownMentions: ["nobody"] })
    expect(requests).toEqual([
      {
        method: "POST",
        target: "/v1/feed/posts",
        body: {
          text: "Works on iPhone too",
          agentId: "caller",
          replyToId: "post-1",
          media: [{ path: "/tmp/after.png" }]
        }
      }
    ])
  })

  it("reads a page of threads and passes back where the next one starts", async () => {
    const thread = { rootId: "post-1", bumpedAt: saved.createdAt, posts: [saved] }
    const requests = answering({ threads: [thread], next: "2099-12-31T00:00:00.000Z" })

    const page = await call(local, "feed.read", { agentId: "caller", limit: 1 })

    expect(page).toEqual({ items: [{ posts: [item] }], next: "2099-12-31T00:00:00.000Z" })
    expect(requests[0]?.target).toBe("/v1/feed?agentId=caller&limit=1")
  })

  it("likes and deletes as the calling chat", async () => {
    const likes = answering(saved)
    expect(await call(local, "feed.like", { postId: "post-2" })).toEqual(item)
    const deletions = answering(undefined)
    expect(await call(local, "feed.delete", { postId: "post-2" })).toEqual({ deleted: "post-2" })

    expect(likes[0]).toEqual({
      method: "PUT",
      target: "/v1/feed/posts/post-2/like",
      body: { liked: true, agentId: "caller" }
    })
    expect(deletions[0]?.target).toBe("/v1/feed/posts/post-2?agentId=caller")
  })

  it("won't post for an agent on another machine", async () => {
    const requests = answering(saved)

    await expect(call(remote, "feed.post", { text: "Hi" })).rejects.toThrow("your own machine")

    expect(requests).toEqual([])
  })
})
