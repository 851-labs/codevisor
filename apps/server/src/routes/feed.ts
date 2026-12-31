import { randomUUID } from "node:crypto"

import {
  CreateFeedPostRequest,
  FEED_TEXT_LIMIT,
  feedTextLength,
  LikeFeedPostRequest,
  type CreatedFeedPost,
  type FeedPerson,
  type FeedPost
} from "@codevisor/api"

import { addPost, deletePost, setLike } from "../feed/feed-changes.js"
import { capturedMedia } from "../feed/feed-media.js"
import { feedAuthor, feedPeople, resolveMentions, samePerson } from "../feed/feed-people.js"
import { addressedBy, requirePost } from "../feed/feed-pings.js"
import { HttpFailure, matchRoute, readSchema, run, writeJson } from "../server-context.js"
import { isRoute, type RouteContext } from "./route-context.js"

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50

export const routeFeed = async (route: RouteContext): Promise<boolean> => {
  const { request, url } = route
  if (!url.pathname.startsWith("/v1/feed")) return false
  if (isRoute(url, request, "/v1/feed", "GET")) return listFeed(route)
  if (isRoute(url, request, "/v1/feed/people", "GET")) return listPeople(route)
  if (isRoute(url, request, "/v1/feed/posts", "POST")) return createPost(route)

  const likedId = matchRoute(url.pathname, "/v1/feed/posts/:id/like")
  if (likedId !== undefined && request.method === "PUT") return likePost(route, likedId)

  const postId = matchRoute(url.pathname, "/v1/feed/posts/:id")
  if (postId !== undefined && request.method === "GET") return readThread(route, postId)
  if (postId !== undefined && request.method === "DELETE") return removePost(route, postId)
  return false
}

const listFeed = async ({ services, response, url }: RouteContext): Promise<boolean> => {
  const query = url.searchParams
  const page = await run(
    services.db.listFeed({
      before: query.get("before") ?? undefined,
      limit: limitOf(query),
      agentId: query.get("agentId") ?? undefined
    })
  )
  writeJson(response, 200, page)
  return true
}

const listPeople = async (route: RouteContext): Promise<boolean> => {
  const people = await feedPeople(route, route.url.searchParams.get("query") ?? "")
  writeJson(route.response, 200, { people })
  return true
}

const createPost = async (route: RouteContext): Promise<boolean> => {
  const { services, request, response, config } = route
  const payload = await readSchema(request, CreateFeedPostRequest)
  const author = await feedAuthor(route, payload.agentId)
  const text = postText(payload, author)
  const parent = await parentOf(route, payload.replyToId)
  const thread = await threadAround(route, parent)
  const mentions = await resolveMentions(route, text, payload.mentions ?? [], thread)

  const id = payload.id ?? randomUUID()
  const post: FeedPost = {
    id,
    rootId: parent?.rootId ?? id,
    ...(parent === undefined ? {} : { replyToId: parent.id }),
    machineId: config.id,
    author,
    text,
    media: await capturedMedia(services, payload.media ?? []),
    mentions: mentions.people,
    likes: [],
    createdAt: timeAfter(thread.at(-1))
  }
  await addPost(route, post, thread)

  const created: CreatedFeedPost = {
    post,
    pinged: addressedBy(post, thread).map((person) => person.handle),
    unknownMentions: mentions.unknown
  }
  writeJson(response, 201, created)
  return true
}

const readThread = async (route: RouteContext, id: string): Promise<boolean> => {
  const { services, response } = route
  const post = requirePost(await run(services.db.getFeedPost(id)), id)
  const thread = await run(services.db.getFeedThread(post.rootId))
  if (thread === undefined) throw new HttpFailure(404, `Thread not found: ${post.rootId}`)
  writeJson(response, 200, thread)
  return true
}

const likePost = async (route: RouteContext, id: string): Promise<boolean> => {
  const { services, request, response } = route
  const { liked, agentId } = await readSchema(request, LikeFeedPostRequest)
  requirePost(await run(services.db.getFeedPost(id)), id)

  const by = await feedAuthor(route, agentId)
  await setLike(route, { postId: id, by, liked, at: new Date().toISOString() })
  writeJson(response, 200, requirePost(await run(services.db.getFeedPost(id)), id))
  return true
}

const removePost = async (route: RouteContext, id: string): Promise<boolean> => {
  const { services, response, url } = route
  const post = requirePost(await run(services.db.getFeedPost(id)), id)
  const by = await feedAuthor(route, url.searchParams.get("agentId") ?? undefined)
  if (by.kind !== "user" && !samePerson(by, post.author)) {
    throw new HttpFailure(403, "You can only delete your own posts")
  }
  await deletePost(route, id)
  response.writeHead(204)
  response.end()
  return true
}

const postText = (payload: CreateFeedPostRequest, author: FeedPerson): string => {
  const text = payload.text.trim()
  if (text === "" && (payload.media ?? []).length === 0) {
    throw new HttpFailure(422, "A post needs text, an image or a video")
  }
  if (author.kind !== "user") requireShortText(text)
  return text
}

const requireShortText = (text: string): void => {
  const length = feedTextLength(text)
  if (length <= FEED_TEXT_LIMIT) return

  throw new HttpFailure(
    422,
    `That's ${length} characters and a post can have ${FEED_TEXT_LIMIT}. Keep only what matters and post again`
  )
}

const parentOf = async (
  { services }: RouteContext,
  id: string | undefined
): Promise<FeedPost | undefined> => {
  if (id === undefined) return undefined
  return requirePost(await run(services.db.getFeedPost(id)), id)
}

const threadAround = async (
  { services }: RouteContext,
  post: FeedPost | undefined
): Promise<ReadonlyArray<FeedPost>> => {
  if (post === undefined) return []
  return (await run(services.db.getFeedThread(post.rootId)))?.posts ?? []
}

const timeAfter = (previous: FeedPost | undefined): string => {
  const now = Date.now()
  if (previous === undefined) return new Date(now).toISOString()
  return new Date(Math.max(now, Date.parse(previous.createdAt) + 1)).toISOString()
}

const limitOf = (query: URLSearchParams): number => {
  const parsed = Number.parseInt(query.get("limit") ?? "", 10)
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIMIT
  return Math.min(parsed, MAX_LIMIT)
}
