import {
  decode,
  FleetFeedChange,
  FLEET_FEED_PATH,
  type FeedChange,
  type FeedLike,
  type FeedPost
} from "@codevisor/api"

import { broadcastToOtherMachines } from "../fleet-broadcast.js"
import type { FleetCall } from "../routes/fleet-calls.js"
import { appendAndPublish, HttpFailure, run, swallowError } from "../server-context.js"
import { copyMissingMedia } from "./feed-media.js"
import type { FeedHost } from "./feed-people.js"
import { addressedBy, pingAgentsHere } from "./feed-pings.js"

const SHARED_THREAD_POSTS = 30

export const addPost = async (
  host: FeedHost,
  post: FeedPost,
  thread: ReadonlyArray<FeedPost>
): Promise<void> => {
  if (!(await saved(host, { type: "post", post }))) return

  const parent = thread.find((earlier) => earlier.id === post.replyToId)
  const wakes = addressedBy(post, parent).flatMap((person) => person.machineId ?? [])
  await share(host, {
    change: { type: "post", post },
    thread: thread.length === 0 ? undefined : rootAndLatest(thread),
    wakes
  })
  await pingAgentsHere(host, post, parent)
}

export const setLike = async (host: FeedHost, like: FeedLike): Promise<void> => {
  if (await saved(host, { type: "like", like }))
    await share(host, { change: { type: "like", like } })
}

export const deletePost = async (host: FeedHost, postId: string): Promise<void> => {
  const change: FeedChange = { type: "deleted", postId, at: new Date().toISOString() }
  if (await saved(host, change)) await share(host, { change })
}

export const receiveFeedChange = async (
  host: FeedHost,
  call: FleetCall,
  args: unknown
): Promise<{ readonly saved: boolean }> => {
  if (!call.verified) throw new HttpFailure(403, "Only machines on this account can post here")
  const { change, thread = [] } = fleetChangeOf(args)
  for (const post of thread) await receive(host, { type: "post", post })
  return { saved: await receive(host, change) }
}

const receive = async (host: FeedHost, change: FeedChange): Promise<boolean> => {
  if (!(await saved(host, change))) return false

  if (change.type === "post") void welcome(host, change.post).catch(swallowError)
  return true
}

const welcome = async (host: FeedHost, post: FeedPost): Promise<void> => {
  const { services, config } = host
  await copyMissingMedia(services, config, post).catch(swallowError)
  await pingAgentsHere(host, post, await parentOf(host, post))
}

const parentOf = async (
  { services }: FeedHost,
  { replyToId }: FeedPost
): Promise<FeedPost | undefined> => {
  if (replyToId === undefined) return undefined
  return run(services.db.getFeedPost(replyToId))
}

const saved = async (host: FeedHost, change: FeedChange): Promise<boolean> => {
  const { services, fanout } = host
  if (!(await record(host, change))) return false

  await appendAndPublish(services.db, fanout, "feed.changed", "feed", { change })
  return true
}

const record = ({ services: { db } }: FeedHost, change: FeedChange): Promise<boolean> => {
  if (change.type === "post") return run(db.recordFeedPost(change.post))
  if (change.type === "like") return run(db.recordFeedLike(change.like))
  return run(db.deleteFeedPost(change.postId, change.at))
}

const rootAndLatest = (thread: ReadonlyArray<FeedPost>): ReadonlyArray<FeedPost> => {
  if (thread.length <= SHARED_THREAD_POSTS) return thread
  return [...thread.slice(0, 1), ...thread.slice(1 - SHARED_THREAD_POSTS)]
}

const share = async ({ services, config }: FeedHost, args: FleetFeedChange): Promise<void> => {
  await broadcastToOtherMachines(services, config.id, { kind: "feed", path: FLEET_FEED_PATH, args })
}

const fleetChangeOf = (args: unknown): FleetFeedChange => {
  try {
    return decode(FleetFeedChange)(args)
  } catch {
    throw new HttpFailure(400, "Expected { change }")
  }
}
