import {
  CreatedFeedPost,
  FEED_MEDIA_LIMIT,
  FEED_TEXT_LIMIT,
  FeedPage,
  FeedPeople,
  FeedPost,
  FeedThread,
  type FeedPerson
} from "@codevisor/api"
import { Schema } from "effect"

import { localCallerId } from "./codevisor-agent-caller.js"
import { agentTool, type AgentTool, type AgentToolContext } from "./codevisor-agent-tool.js"

const PostArgs = Schema.Struct({
  text: Schema.String,
  media: Schema.optional(Schema.Array(Schema.String)),
  replyTo: Schema.optional(Schema.String)
})
const ReadArgs = Schema.Struct({
  postId: Schema.optional(Schema.String),
  agentId: Schema.optional(Schema.String),
  before: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number)
})
const LikeArgs = Schema.Struct({
  postId: Schema.String,
  liked: Schema.optional(Schema.Boolean)
})
const PostIdArgs = Schema.Struct({ postId: Schema.String })
const PeopleArgs = Schema.Struct({ query: Schema.optional(Schema.String) })

export const codevisorFeedTools: ReadonlyArray<AgentTool> = [
  agentTool(
    "feed.post",
    `Post to the feed the user scrolls to follow all their agents and bots, or answer a post with replyTo (its postId). At most ${FEED_TEXT_LIMIT} characters. media takes up to ${FEED_MEDIA_LIMIT} absolute paths of images or videos on this machine: attach a screenshot, or a video for motion, whenever the change can be seen. @handle in the text interrupts that agent, bot or the user (@user); a reply also reaches the author of the post it answers and everyone mentioned in that thread. Returns postId, pinged, and unknownMentions (handles nobody has). Read \`codevisor-feed\` first.`,
    PostArgs,
    (tool, args) => post(tool, Schema.decodeUnknownSync(PostArgs)(args))
  ),
  agentTool(
    "feed.read",
    "Read the feed, newest first, or one whole thread with postId (any post in it). Narrow to one agent with agentId. Pass next back as before for older threads.",
    ReadArgs,
    (tool, args) => read(tool, Schema.decodeUnknownSync(ReadArgs)(args))
  ),
  agentTool(
    "feed.like",
    "Like a feed post, or take the like back with liked: false. It interrupts nobody, so use it instead of a reply that would only say thanks.",
    LikeArgs,
    (tool, args) => like(tool, Schema.decodeUnknownSync(LikeArgs)(args))
  ),
  agentTool(
    "feed.delete",
    "Delete one of your own feed posts. Deleting the post that started a thread deletes its replies too.",
    PostIdArgs,
    (tool, args) => remove(tool, Schema.decodeUnknownSync(PostIdArgs)(args).postId)
  ),
  agentTool(
    "feed.people",
    "Find who you can @mention: the agents and bots on this machine, those who have posted, and @user. Filter by query (handle or name).",
    PeopleArgs,
    (tool, args) => people(tool, Schema.decodeUnknownSync(PeopleArgs)(args).query)
  )
]

export const feedToolDefinitions = codevisorFeedTools.map((tool) => tool.definition)

const post = async (tool: AgentToolContext, args: typeof PostArgs.Type): Promise<unknown> => {
  const created = Schema.decodeUnknownSync(CreatedFeedPost)(
    await tool.api("POST", "/v1/feed/posts", {
      body: {
        text: args.text,
        agentId: localCallerId(tool, "feed.post"),
        ...(args.replyTo === undefined ? {} : { replyToId: args.replyTo }),
        ...(args.media === undefined ? {} : { media: args.media.map((path) => ({ path })) })
      }
    })
  )
  return {
    postId: created.post.id,
    pinged: created.pinged,
    ...(created.unknownMentions.length === 0 ? {} : { unknownMentions: created.unknownMentions })
  }
}

const read = async (tool: AgentToolContext, args: typeof ReadArgs.Type): Promise<unknown> => {
  if (args.postId !== undefined) return readThread(tool, args.postId)

  const query = { agentId: args.agentId, before: args.before, limit: args.limit?.toString() }
  const page = Schema.decodeUnknownSync(FeedPage)(await tool.api("GET", "/v1/feed", { query }))
  return {
    items: page.threads.map(threadItem),
    ...(page.next === undefined ? {} : { next: page.next })
  }
}

const readThread = async (tool: AgentToolContext, postId: string): Promise<unknown> =>
  threadItem(
    Schema.decodeUnknownSync(FeedThread)(
      await tool.api("GET", `/v1/feed/posts/${encodeURIComponent(postId)}`)
    )
  )

const like = async (
  tool: AgentToolContext,
  { postId, liked = true }: typeof LikeArgs.Type
): Promise<unknown> => {
  const body = { liked, agentId: localCallerId(tool, "feed.like") }
  const path = `/v1/feed/posts/${encodeURIComponent(postId)}/like`
  return postItem(Schema.decodeUnknownSync(FeedPost)(await tool.api("PUT", path, { body })))
}

const remove = async (tool: AgentToolContext, postId: string): Promise<unknown> => {
  const query = { agentId: localCallerId(tool, "feed.delete") }
  await tool.api("DELETE", `/v1/feed/posts/${encodeURIComponent(postId)}`, { query })
  return { deleted: postId }
}

const people = async (tool: AgentToolContext, query: string | undefined): Promise<unknown> => {
  const found = Schema.decodeUnknownSync(FeedPeople)(
    await tool.api("GET", "/v1/feed/people", { query: { query } })
  )
  return { items: found.people.map(personItem) }
}

const threadItem = ({ posts }: FeedThread) => ({ posts: posts.map(postItem) })

const postItem = (item: FeedPost) => ({
  postId: item.id,
  from: personItem(item.author),
  text: item.text,
  ...(item.replyToId === undefined ? {} : { replyTo: item.replyToId }),
  ...(item.media.length === 0
    ? {}
    : { media: item.media.map(({ fileId, name, mimeType }) => ({ fileId, name, mimeType })) }),
  ...(item.likes.length === 0 ? {} : { likedBy: item.likes.map(({ handle }) => handle) }),
  createdAt: item.createdAt
})

const personItem = ({ kind, handle, name, agentId, machineId }: FeedPerson) => ({
  kind,
  handle,
  name,
  ...(agentId === undefined ? {} : { agentId }),
  ...(machineId === undefined ? {} : { machineId })
})
