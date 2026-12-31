import {
  FeedMedia,
  FeedPerson,
  decode,
  type FeedLike,
  type FeedPage,
  type FeedPost,
  type FeedThread
} from "@codevisor/api"
import type Database from "better-sqlite3"
import { Schema, type Effect } from "effect"

import { attempt, type DatabaseError } from "./errors.js"
import { integer, nullable, rowReader, text } from "./row-reader.js"
import type { ServiceContext } from "./service-context.js"

export interface FeedQuery {
  readonly before?: string | undefined
  readonly limit: number
  readonly agentId?: string | undefined
}

export interface FeedService {
  readonly recordFeedPost: (post: FeedPost) => Effect.Effect<boolean, DatabaseError>
  readonly recordFeedLike: (like: FeedLike) => Effect.Effect<boolean, DatabaseError>
  readonly deleteFeedPost: (id: string, at: string) => Effect.Effect<boolean, DatabaseError>
  readonly getFeedPost: (id: string) => Effect.Effect<FeedPost | undefined, DatabaseError>
  readonly getFeedThread: (rootId: string) => Effect.Effect<FeedThread | undefined, DatabaseError>
  readonly listFeed: (query: FeedQuery) => Effect.Effect<FeedPage, DatabaseError>
  readonly listFeedAuthors: Effect.Effect<ReadonlyArray<FeedPerson>, DatabaseError>
  readonly listFeedMedia: Effect.Effect<ReadonlyArray<FeedMediaHolder>, DatabaseError>
}

export interface FeedMediaHolder {
  readonly machineId: string
  readonly media: ReadonlyArray<FeedMedia>
}

export const feedPersonKey = (person: FeedPerson): string =>
  person.kind === "user" ? "user" : `${person.machineId ?? ""}:${person.agentId ?? ""}`

export const makeFeedService = ({ sqlite }: ServiceContext): FeedService => ({
  recordFeedPost: (post) =>
    attempt("recordFeedPost", () => {
      if (isDeleted(sqlite, post)) return false
      return sqlite.prepare(feedSql.insertPost).run(postColumns(post)).changes > 0
    }),
  recordFeedLike: (like) =>
    attempt("recordFeedLike", () => {
      const row = {
        postId: like.postId,
        liker: feedPersonKey(like.by),
        person: JSON.stringify(like.by),
        liked: like.liked ? 1 : 0,
        at: like.at
      }
      return sqlite.prepare(feedSql.upsertLike).run(row).changes > 0
    }),
  deleteFeedPost: (id, at) =>
    attempt("deleteFeedPost", () =>
      sqlite.transaction(() => {
        const isNew = sqlite.prepare(feedSql.insertDeletion).run(id, at).changes > 0
        sqlite.prepare(feedSql.deletePosts).run({ id })
        return isNew
      })()
    ),
  getFeedPost: (id) =>
    attempt("getFeedPost", () => {
      const row = postRows.maybe(sqlite.prepare(feedSql.post).get(id))
      return row === undefined ? undefined : postFromRow(sqlite, row)
    }),
  getFeedThread: (rootId) =>
    attempt("getFeedThread", () => {
      const root = threadRows.maybe(sqlite.prepare(feedSql.thread).get({ rootId }))
      return root === undefined ? undefined : threadFromRow(sqlite, root)
    }),
  listFeed: (query) =>
    attempt("listFeed", () => {
      const rows = threadRows.all(
        sqlite.prepare(feedSql.threads).all({
          before: query.before ?? null,
          agentId: query.agentId ?? null,
          limit: query.limit + 1
        })
      )
      const threads = rows.slice(0, query.limit).map((row) => threadFromRow(sqlite, row))
      const last = threads.at(-1)
      if (rows.length <= query.limit || last === undefined) return { threads }
      return { threads, next: last.bumpedAt }
    }),
  listFeedAuthors: attempt("listFeedAuthors", () =>
    authorRows
      .all(sqlite.prepare(feedSql.authors).all())
      .map((row) => decodePerson(JSON.parse(row.author)))
  ),
  listFeedMedia: attempt("listFeedMedia", () =>
    mediaRows.all(sqlite.prepare(feedSql.media).all()).map((row) => ({
      machineId: row.machine_id,
      media: decodeMedia(JSON.parse(row.media))
    }))
  )
})

const decodePerson = decode(FeedPerson)
const decodePeople = decode(Schema.Array(FeedPerson))
const decodeMedia = decode(Schema.Array(FeedMedia))

const isDeleted = (sqlite: Database.Database, post: FeedPost): boolean =>
  sqlite.prepare(feedSql.deletionOf).get(post.id, post.rootId) !== undefined

const postColumns = (post: FeedPost) => ({
  id: post.id,
  rootId: post.rootId,
  replyToId: post.replyToId ?? null,
  machineId: post.machineId,
  authorKind: post.author.kind,
  authorAgentId: post.author.agentId ?? null,
  author: JSON.stringify(post.author),
  text: post.text,
  media: JSON.stringify(post.media),
  mentions: JSON.stringify(post.mentions),
  createdAt: post.createdAt
})

type PostRow = ReturnType<typeof postRows.one>

const postFromRow = (sqlite: Database.Database, row: PostRow): FeedPost => ({
  id: row.id,
  rootId: row.root_id,
  ...(row.reply_to_id === null ? {} : { replyToId: row.reply_to_id }),
  machineId: row.machine_id,
  author: decodePerson(JSON.parse(row.author)),
  text: row.text,
  media: decodeMedia(JSON.parse(row.media)),
  mentions: decodePeople(JSON.parse(row.mentions)),
  likes: likersOf(sqlite, row.id),
  createdAt: row.created_at
})

const likersOf = (sqlite: Database.Database, postId: string): ReadonlyArray<FeedPerson> =>
  likeRows
    .all(sqlite.prepare(feedSql.likes).all(postId))
    .map((row) => decodePerson(JSON.parse(row.person)))

const threadFromRow = (
  sqlite: Database.Database,
  row: ReturnType<typeof threadRows.one>
): FeedThread => ({
  rootId: row.id,
  bumpedAt: row.bumped_at,
  posts: postRows
    .all(sqlite.prepare(feedSql.threadPosts).all(row.id))
    .map((post) => postFromRow(sqlite, post))
})

const postRows = rowReader({
  id: text,
  root_id: text,
  reply_to_id: nullable(text),
  machine_id: text,
  author: text,
  text: text,
  media: text,
  mentions: text,
  created_at: text
})

const threadRows = rowReader({ id: text, bumped_at: text })
const likeRows = rowReader({ person: text, liked: integer })
const authorRows = rowReader({ author: text })
const mediaRows = rowReader({ machine_id: text, media: text })

const bumpedThreads = `select root.id as id, max(root.created_at, coalesce((
    select max(answer.created_at) from feed_posts answer
    where answer.root_id = root.id and answer.author_kind <> 'user'
      and exists (select 1 from feed_posts asked
        where asked.root_id = root.id and asked.author_kind = 'user'
          and asked.created_at < answer.created_at)
  ), '')) as bumped_at
  from feed_posts root where root.id = root.root_id`

const feedSql = {
  insertPost: `insert or ignore into feed_posts (
      id, root_id, reply_to_id, machine_id, author_kind, author_agent_id,
      author, text, media, mentions, created_at
    ) values (
      @id, @rootId, @replyToId, @machineId, @authorKind, @authorAgentId,
      @author, @text, @media, @mentions, @createdAt
    )`,
  upsertLike: `insert into feed_likes (post_id, liker, person, liked, updated_at)
    values (@postId, @liker, @person, @liked, @at)
    on conflict(post_id, liker) do update set
      person = excluded.person, liked = excluded.liked, updated_at = excluded.updated_at
    where excluded.updated_at > feed_likes.updated_at`,
  insertDeletion: "insert or ignore into feed_deletions (post_id, deleted_at) values (?, ?)",
  deletePosts: "delete from feed_posts where id = @id or root_id = @id",
  deletionOf: "select 1 from feed_deletions where post_id in (?, ?)",
  post: "select * from feed_posts where id = ?",
  threadPosts: "select * from feed_posts where root_id = ? order by created_at, id",
  likes: "select person, liked from feed_likes where post_id = ? and liked = 1 order by updated_at",
  thread: `select * from (${bumpedThreads}) where id = @rootId`,
  threads: `select * from (${bumpedThreads}) thread
    where (@before is null or thread.bumped_at < @before)
      and (@agentId is null or exists (select 1 from feed_posts by_agent
        where by_agent.root_id = thread.id and by_agent.author_agent_id = @agentId))
    order by thread.bumped_at desc, thread.id desc limit @limit`,
  authors: `select author, max(created_at) from feed_posts where author_kind <> 'user'
    group by author_agent_id order by max(created_at) desc`,
  media: `select machine_id, media from feed_posts where media <> '[]'
    order by created_at desc limit 200`
}
