import type { FeedLike, FeedPerson, FeedPost } from "@codevisor/api"
import { describe, expect, it, onTestFinished } from "vitest"

import { makeDatabase } from "./index.js"
import { run, tempDatabase } from "./test-support.js"

const user: FeedPerson = { kind: "user", handle: "user", name: "You" }
const pike: FeedPerson = {
  kind: "agent",
  handle: "pike",
  name: "Fix login",
  agentId: "chat-pike",
  machineId: "machine-a"
}
const scout: FeedPerson = {
  kind: "bot",
  handle: "scout",
  name: "Scout",
  agentId: "chat-scout",
  machineId: "machine-b",
  botId: "bot-scout"
}

const at = (minute: number): string => new Date(Date.UTC(2100, 0, 1, 0, minute)).toISOString()

const post = (
  id: string,
  author: FeedPerson,
  minute: number,
  extra: Partial<FeedPost> = {}
): FeedPost => ({
  id,
  rootId: id,
  machineId: author.machineId ?? "machine-a",
  author,
  text: `post ${id}`,
  media: [],
  mentions: [],
  likes: [],
  createdAt: at(minute),
  ...extra
})

const reply = (id: string, to: FeedPost, author: FeedPerson, minute: number): FeedPost =>
  post(id, author, minute, { rootId: to.rootId, replyToId: to.id })

const like = (by: FeedPerson, liked: boolean, minute: number): FeedLike => ({
  postId: "root",
  by,
  liked,
  at: at(minute)
})

const openFeed = async (posts: ReadonlyArray<FeedPost> = []) => {
  const db = await run(makeDatabase({ filename: tempDatabase(), serverId: "machine-a" }))
  onTestFinished(() => run(db.close))
  for (const item of posts) await run(db.recordFeedPost(item))

  const roots = async (query: Partial<Parameters<typeof db.listFeed>[0]> = {}) =>
    (await run(db.listFeed({ limit: 10, ...query }))).threads.map((thread) => thread.rootId)
  return { db, roots }
}

describe("feed storage", () => {
  it("brings a post back to the top when an agent answers the user, and not before", async () => {
    const old = post("old", pike, 1)
    const recent = post("recent", scout, 2)
    const { db, roots } = await openFeed([old, recent])

    await run(db.recordFeedPost(reply("note", old, scout, 3)))
    const afterAgentsTalk = await roots()
    await run(db.recordFeedPost(reply("ask", old, user, 4)))
    const afterUserAsks = await roots()
    await run(db.recordFeedPost(reply("answer", old, pike, 5)))

    expect(afterAgentsTalk).toEqual(["recent", "old"])
    expect(afterUserAsks).toEqual(["recent", "old"])
    expect(await roots()).toEqual(["old", "recent"])
    const thread = await run(db.getFeedThread("old"))
    expect(thread?.bumpedAt).toBe(at(5))
    expect(thread?.posts.map(({ id }) => id)).toEqual(["old", "note", "ask", "answer"])
  })

  it("keeps each post once, however often it arrives", async () => {
    const { db } = await openFeed()
    const image = {
      fileId: "file-1",
      name: "after.png",
      mimeType: "image/png",
      sizeBytes: 12,
      sha256: "abc"
    }
    const first = post("first", pike, 1, { mentions: [user], media: [image] })

    const arrivals = [
      await run(db.recordFeedPost(first)),
      await run(db.recordFeedPost({ ...first, text: "changed" }))
    ]

    expect(arrivals).toEqual([true, false])
    expect(await run(db.getFeedPost("first"))).toEqual(first)
    expect(await run(db.listFeedMedia)).toEqual([{ machineId: "machine-a", media: [image] }])
  })

  it("keeps a deleted post away, even when it arrives after its deletion", async () => {
    const root = post("root", pike, 1)
    const { db, roots } = await openFeed([root, reply("reply", root, user, 2)])

    const deletions = [
      await run(db.deleteFeedPost("root", at(3))),
      await run(db.deleteFeedPost("root", at(4))),
      await run(db.deleteFeedPost("late", at(3)))
    ]
    const arrivals = [
      await run(db.recordFeedPost(root)),
      await run(db.recordFeedPost(reply("late-reply", root, scout, 5))),
      await run(db.recordFeedPost(post("late", scout, 1)))
    ]

    expect(deletions).toEqual([true, false, true])
    expect(arrivals).toEqual([false, false, false])
    expect(await roots()).toEqual([])
  })

  it("settles likes on the latest choice, whatever order they arrive in", async () => {
    const { db } = await openFeed([post("root", pike, 1)])
    await run(db.recordFeedLike(like(user, true, 2)))
    await run(db.recordFeedLike(like(scout, false, 5)))
    const stale = await run(db.recordFeedLike(like(scout, true, 4)))

    expect(stale).toBe(false)
    expect((await run(db.getFeedPost("root")))?.likes).toEqual([user])
  })

  it("pages through the feed, and narrows it to an agent", async () => {
    const mine = post("mine", user, 3)
    const { db, roots } = await openFeed([
      post("plain", pike, 1),
      post("calls-me", scout, 2, { mentions: [user] }),
      mine,
      reply("to-me", mine, pike, 4),
      post("talks-to-itself", user, 5, { mentions: [user] })
    ])

    const first = await run(db.listFeed({ limit: 2 }))

    expect(first.threads.map(({ rootId }) => rootId)).toEqual(["talks-to-itself", "mine"])
    expect(await roots({ before: first.next })).toEqual(["calls-me", "plain"])
    expect((await run(db.listFeed({ limit: 4 }))).next).toBeUndefined()
    expect(await roots({ agentId: "chat-pike" })).toEqual(["mine", "plain"])
    expect((await run(db.listFeedAuthors)).map(({ handle }) => handle)).toEqual(["pike", "scout"])
  })
})
