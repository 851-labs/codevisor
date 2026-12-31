import {
  FEED_USER_HANDLE,
  type Bot,
  type FeedPerson,
  type FeedPost,
  type SessionSummary,
  type Workspace
} from "@codevisor/api"

import { botForChat } from "../routes/bot-turns.js"
import type { RouteContext } from "../routes/route-context.js"
import { findWorkspace } from "../routes/workspace-lookups.js"
import { HttpFailure, run } from "../server-context.js"
import { agentHandle, botHandle, type FeedNeighbors } from "./feed-handles.js"

export type FeedHost = Pick<RouteContext, "services" | "fanout" | "routeState" | "config">

export const feedUser: FeedPerson = { kind: "user", handle: FEED_USER_HANDLE, name: "You" }

export const samePerson = (left: FeedPerson, right: FeedPerson): boolean => {
  if (left.kind === "user" || right.kind === "user") return left.kind === right.kind
  return left.agentId === right.agentId && left.machineId === right.machineId
}

export const feedAuthor = async (
  host: FeedHost,
  agentId: string | undefined
): Promise<FeedPerson> => {
  if (agentId === undefined) return feedUser
  const { services, config } = host
  const chat = await run(services.db.getSessionSummary(agentId)).catch(() => undefined)
  if (chat === undefined) throw new HttpFailure(404, `Agent not found: ${agentId}`)

  const bot = await botForChat(services, chat.id)
  if (bot !== undefined) return botPerson(bot, config.id)

  return agentPerson(chat, await workspaceOf(host, chat), await neighborsOf(host), config.id)
}

export const feedPeople = async (
  host: FeedHost,
  query: string
): Promise<ReadonlyArray<FeedPerson>> => {
  const wanted = query.trim().toLowerCase()
  const known = [feedUser, ...(await peopleHere(host)), ...(await peopleSeen(host))]
  return withoutRepeats(known).filter((person) => matches(person, wanted))
}

export interface ResolvedMentions {
  readonly people: ReadonlyArray<FeedPerson>
  readonly unknown: ReadonlyArray<string>
}

export const resolveMentions = async (
  host: FeedHost,
  text: string,
  chosen: ReadonlyArray<FeedPerson>,
  thread: ReadonlyArray<FeedPost>
): Promise<ResolvedMentions> => {
  const handles = mentionedHandles(text)
  if (handles.length === 0) return { people: [], unknown: [] }

  const candidates = [
    ...chosen,
    ...thread.map((post) => post.author),
    feedUser,
    ...(await peopleHere(host)),
    ...(await peopleSeen(host))
  ]
  const found = handles.map((handle) => ({
    handle,
    person: candidates.find((person) => person.handle.toLowerCase() === handle)
  }))
  return {
    people: withoutRepeats(found.flatMap(({ person }) => (person === undefined ? [] : [person]))),
    unknown: found.filter(({ person }) => person === undefined).map(({ handle }) => handle)
  }
}

const mentionPattern = /(?<![\p{L}\p{N}_/@.])@([\p{L}\p{N}][\p{L}\p{N}_-]*)/gu

export const mentionedHandles = (text: string): ReadonlyArray<string> => [
  ...new Set([...text.matchAll(mentionPattern)].map((match) => match[1]!.toLowerCase()))
]

const neighborsOf = async ({ services }: FeedHost): Promise<FeedNeighbors> => ({
  bots: await run(services.db.listBots),
  workspaces: await run(services.db.listWorkspaces)
})

const peopleHere = async (host: FeedHost): Promise<ReadonlyArray<FeedPerson>> => {
  const { services, config } = host
  const neighbors = await neighborsOf(host)
  const bots = neighbors.bots.filter((bot) => !bot.isArchived)
  const botWorkspaces = new Set(neighbors.bots.map((bot) => bot.workspaceId.toLowerCase()))
  const workspaces = neighbors.workspaces
    .filter((workspace) => !workspace.isArchived && !botWorkspaces.has(workspace.id.toLowerCase()))
    .toSorted(byNewest)
  const chats = new Map(
    (await run(services.db.listSessions)).map((chat) => [chat.id.toLowerCase(), chat])
  )
  const agents = workspaces.flatMap((workspace) => {
    const chat = chats.get(workspace.mainSessionId?.toLowerCase() ?? "")
    if (chat === undefined || chat.isArchived === true) return []
    return [agentPerson(chat, workspace, neighbors, config.id)]
  })
  return [...bots.map((bot) => botPerson(bot, config.id)), ...agents]
}

const workspaceOf = async (
  { services }: FeedHost,
  { workspaceId }: SessionSummary
): Promise<Workspace | undefined> => {
  if (workspaceId === undefined) return undefined
  return findWorkspace(services, workspaceId)
}

const peopleSeen = ({ services }: FeedHost): Promise<ReadonlyArray<FeedPerson>> =>
  run(services.db.listFeedAuthors)

const botPerson = (bot: Bot, machineId: string): FeedPerson => ({
  kind: "bot",
  handle: botHandle(bot),
  name: bot.name,
  agentId: bot.sessionId,
  machineId,
  botId: bot.id,
  harnessId: bot.harnessId
})

const agentPerson = (
  chat: SessionSummary,
  workspace: Workspace | undefined,
  neighbors: FeedNeighbors,
  machineId: string
): FeedPerson => ({
  kind: "agent",
  handle: agentHandle(chat, workspace, neighbors),
  name: chat.title,
  agentId: chat.id,
  machineId,
  harnessId: chat.harnessId
})

const byNewest = (left: Workspace, right: Workspace): number =>
  (right.updatedAt ?? right.createdAt).localeCompare(left.updatedAt ?? left.createdAt)

const withoutRepeats = (people: ReadonlyArray<FeedPerson>): ReadonlyArray<FeedPerson> =>
  people.filter(
    (person, index) => people.findIndex((candidate) => samePerson(candidate, person)) === index
  )

const matches = (person: FeedPerson, wanted: string): boolean =>
  wanted === "" ||
  person.handle.toLowerCase().includes(wanted) ||
  person.name.toLowerCase().includes(wanted)
