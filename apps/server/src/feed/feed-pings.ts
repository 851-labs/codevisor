import type { AttachmentRef, FeedPerson, FeedPost, SessionSummary } from "@codevisor/api"
import type { ChatNotice } from "@codevisor/runner/standalone"

import { drainPromptQueue } from "../routes/prompt-queue.js"
import { attribute } from "../routes/session-event-messages.js"
import {
  HttpFailure,
  run,
  sessionIsArchived,
  swallowError,
  type CodevisorServerServices
} from "../server-context.js"
import { mediaAttachments } from "./feed-media.js"
import { samePerson, type FeedHost } from "./feed-people.js"

const EXCERPT_LENGTH = 120

export const addressedBy = (
  post: FeedPost,
  thread: ReadonlyArray<FeedPost>
): ReadonlyArray<FeedPerson> => {
  const earlier = thread.filter((other) => other.createdAt < post.createdAt)
  const parent = answeredBy(post, earlier)
  const addressed = [
    ...(parent === undefined ? [] : [parent.author]),
    ...post.mentions,
    ...earlier.flatMap(({ mentions }) => mentions)
  ]
  return addressed.filter(
    (person, index) =>
      !samePerson(person, post.author) &&
      addressed.findIndex((candidate) => samePerson(candidate, person)) === index
  )
}

const answeredBy = (post: FeedPost, thread: ReadonlyArray<FeedPost>): FeedPost | undefined =>
  thread.find(({ id }) => id === post.replyToId)

export const pingAgentsHere = async (
  host: FeedHost,
  post: FeedPost,
  thread: ReadonlyArray<FeedPost>
): Promise<void> => {
  const { services, config } = host
  const here = addressedBy(post, thread).filter((person) => person.machineId === config.id)
  if (here.length === 0) return

  const text = feedEvent(post, answeredBy(post, thread))
  const media = await mediaAttachments(services, post)
  for (const person of here) {
    const chat = await listeningChat(host, person.agentId)
    if (chat === undefined) continue
    if (services.notifyCloudChat === undefined) await queueEvent(host, chat.id, text, media)
    else await services.notifyCloudChat(chat.id, cloudNotice(services, post, text))
  }
}

const queueEvent = async (
  { services, fanout, routeState, config }: FeedHost,
  chatId: string,
  text: string,
  media: ReadonlyArray<AttachmentRef>
): Promise<void> => {
  await run(services.db.createPromptQueueItem(chatId, text, media, undefined, undefined, "system"))
  void drainPromptQueue(services, fanout, routeState, config.id, chatId).catch(swallowError)
}

const cloudNotice = (
  { attachments }: CodevisorServerServices,
  { id, media }: FeedPost,
  text: string
): ChatNotice => ({
  id: `feed-${id}`,
  text,
  files: media.map(({ name, mimeType, sha256 }) => ({
    name,
    mimeType,
    path: attachments.objectPath(sha256)
  }))
})

const listeningChat = async (
  { services, config }: FeedHost,
  agentId: string | undefined
): Promise<SessionSummary | undefined> => {
  const visited = new Set<string>()
  let next = agentId
  while (next !== undefined && !visited.has(next)) {
    visited.add(next)
    const chat = await run(services.db.getSessionSummary(next)).catch(() => undefined)
    if (chat === undefined) return undefined
    if (!(await sessionIsArchived(services, chat))) return chat
    next = startedHere(chat, config.id) ? chat.createdByAgentId : undefined
  }
  return undefined
}

const startedHere = (chat: SessionSummary, machineId: string): boolean =>
  (chat.createdByAgentMachineId ?? machineId) === machineId

export const feedEvent = (post: FeedPost, parent: FeedPost | undefined): string => {
  const attributes = [["postId", post.id], ...authorAttributes(post.author)].flatMap(
    ([name, value]) => (value === undefined ? [] : [`${name}="${attribute(value)}"`])
  )
  return [
    `<codevisor-event type="feed.post" ${attributes.join(" ")}>`,
    headline(post, parent),
    "",
    post.text,
    "",
    `Answer in the feed with feed.post({ replyTo: "${post.id}", text }) when you have something to say. Read the thread with feed.read({ postId: "${post.id}" }).`,
    "</codevisor-event>"
  ].join("\n")
}

const authorAttributes = (
  author: FeedPerson
): ReadonlyArray<readonly [string, string | undefined]> => {
  if (author.kind === "user") return [["from", "user"]]
  return [
    ["from", author.kind],
    ["handle", author.handle],
    ["name", author.name],
    ["agentId", author.agentId],
    ["machineId", author.machineId]
  ]
}

const headline = (post: FeedPost, parent: FeedPost | undefined): string => {
  const who = post.author.kind === "user" ? "The user" : `@${post.author.handle}`
  if (parent === undefined) return `${who} mentioned you in a feed post:`
  return `${who} replied in the feed to @${parent.author.handle}'s post "${excerpt(parent.text)}":`
}

const excerpt = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length <= EXCERPT_LENGTH ? line : `${line.slice(0, EXCERPT_LENGTH - 1)}…`
}

export const requirePost = (post: FeedPost | undefined, id: string): FeedPost => {
  if (post === undefined) throw new HttpFailure(404, `Post not found: ${id}`)
  return post
}
