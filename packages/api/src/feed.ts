import { Schema } from "effect"

export const FEED_FEATURE_FLAG = "feed"
export const FLEET_FEED_PATH = "fleet.feed"
export const FLEET_FEED_MEDIA_PATH = "fleet.feed_media"

export const FEED_TEXT_LIMIT = 280
export const FEED_MEDIA_LIMIT = 4
export const FEED_USER_HANDLE = "user"

export const feedTextLength = (text: string): number => Array.from(text).length

export const FeedPerson = Schema.Struct({
  kind: Schema.Literals(["user", "agent", "bot"]),
  handle: Schema.String,
  name: Schema.String,
  agentId: Schema.optional(Schema.String),
  machineId: Schema.optional(Schema.String),
  botId: Schema.optional(Schema.String),
  harnessId: Schema.optional(Schema.String)
})
export type FeedPerson = typeof FeedPerson.Type

export const FeedMedia = Schema.Struct({
  fileId: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  sha256: Schema.String,
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number)
})
export type FeedMedia = typeof FeedMedia.Type

export const FeedPost = Schema.Struct({
  id: Schema.String,
  rootId: Schema.String,
  replyToId: Schema.optional(Schema.String),
  machineId: Schema.String,
  author: FeedPerson,
  text: Schema.String,
  media: Schema.Array(FeedMedia),
  mentions: Schema.Array(FeedPerson),
  likes: Schema.Array(FeedPerson),
  createdAt: Schema.String
})
export type FeedPost = typeof FeedPost.Type

export const FeedThread = Schema.Struct({
  rootId: Schema.String,
  bumpedAt: Schema.String,
  posts: Schema.Array(FeedPost)
})
export type FeedThread = typeof FeedThread.Type

export const FeedPage = Schema.Struct({
  threads: Schema.Array(FeedThread),
  next: Schema.optional(Schema.String)
})
export type FeedPage = typeof FeedPage.Type

export const FeedPeople = Schema.Struct({ people: Schema.Array(FeedPerson) })
export type FeedPeople = typeof FeedPeople.Type

export const FeedLike = Schema.Struct({
  postId: Schema.String,
  by: FeedPerson,
  liked: Schema.Boolean,
  at: Schema.String
})
export type FeedLike = typeof FeedLike.Type

export const FeedChange = Schema.Union([
  Schema.Struct({ type: Schema.Literal("post"), post: FeedPost }),
  Schema.Struct({ type: Schema.Literal("like"), like: FeedLike }),
  Schema.Struct({ type: Schema.Literal("deleted"), postId: Schema.String, at: Schema.String })
])
export type FeedChange = typeof FeedChange.Type

export const FleetFeedChange = Schema.Struct({
  change: FeedChange,
  thread: Schema.optional(Schema.Array(FeedPost)),
  wakes: Schema.optional(Schema.Array(Schema.String))
})
export type FleetFeedChange = typeof FleetFeedChange.Type

export const FleetFeedMediaRequest = Schema.Struct({
  fileId: Schema.String,
  offset: Schema.Number
})
export type FleetFeedMediaRequest = typeof FleetFeedMediaRequest.Type

export const FleetFeedMediaChunk = Schema.Struct({ data: Schema.String })
export type FleetFeedMediaChunk = typeof FleetFeedMediaChunk.Type

export const FeedMediaInput = Schema.Union([
  Schema.Struct({ path: Schema.String }),
  Schema.Struct({ fileId: Schema.String })
])
export type FeedMediaInput = typeof FeedMediaInput.Type

export const CreateFeedPostRequest = Schema.Struct({
  text: Schema.String,
  id: Schema.optional(Schema.String),
  replyToId: Schema.optional(Schema.String),
  media: Schema.optional(Schema.Array(FeedMediaInput)),
  mentions: Schema.optional(Schema.Array(FeedPerson)),
  agentId: Schema.optional(Schema.String)
})
export type CreateFeedPostRequest = typeof CreateFeedPostRequest.Type

export const CreatedFeedPost = Schema.Struct({
  post: FeedPost,
  pinged: Schema.Array(Schema.String),
  unknownMentions: Schema.Array(Schema.String)
})
export type CreatedFeedPost = typeof CreatedFeedPost.Type

export const LikeFeedPostRequest = Schema.Struct({
  liked: Schema.Boolean,
  agentId: Schema.optional(Schema.String)
})
export type LikeFeedPostRequest = typeof LikeFeedPostRequest.Type
