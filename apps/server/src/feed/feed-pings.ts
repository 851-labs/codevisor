import type { FeedPerson, FeedPost, SessionSummary } from "@codevisor/api"

import { drainPromptQueue } from "../routes/prompt-queue.js"
import { attribute } from "../routes/session-event-messages.js"
import { HttpFailure, run, sessionIsArchived, swallowError } from "../server-context.js"
import { mediaAttachments } from "./feed-media.js"
import { samePerson, type FeedHost } from "./feed-people.js"

const EXCERPT_LENGTH = 120

export const addressedBy = (
  post: FeedPost,
  parent: FeedPost | undefined
): ReadonlyArray<FeedPerson> => {
  const addressed = parent === undefined ? post.mentions : [parent.author, ...post.mentions]
  return addressed.filter(
    (person, index) =>
      !samePerson(person, post.author) &&
      addressed.findIndex((candidate) => samePerson(candidate, person)) === index
  )
}

export const pingAgentsHere = async (
  host: FeedHost,
  post: FeedPost,
  parent: FeedPost | undefined
): Promise<void> => {
  const { services, config } = host
  const here = addressedBy(post, parent).filter((person) => person.machineId === config.id)
  if (here.length === 0) return

  const text = feedEvent(post, parent)
  const attachments = await mediaAttachments(services, post)
  for (const person of here) {
    const chat = await listeningChat(host, person.agentId)
    if (chat === undefined) continue
    await run(
      services.db.createPromptQueueItem(chat.id, text, attachments, undefined, undefined, "system")
    )
    void drainPromptQueue(services, host.fanout, host.routeState, config.id, chat.id).catch(
      swallowError
    )
  }
}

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
