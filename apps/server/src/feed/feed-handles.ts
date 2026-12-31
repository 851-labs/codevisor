import { basename } from "node:path"

import type { Bot, SessionSummary, Workspace } from "@codevisor/api"

import { sameId } from "../routes/workspace-lookups.js"

export interface FeedNeighbors {
  readonly bots: ReadonlyArray<Bot>
  readonly workspaces: ReadonlyArray<Workspace>
}

export const botHandle = (bot: Bot): string => basename(bot.rootPath)

export const agentHandle = (
  chat: SessionSummary,
  workspace: Workspace | undefined,
  neighbors: FeedNeighbors
): string => {
  const suffix = chat.id.slice(-4).toLowerCase()
  if (workspace === undefined || workspace.handle === "") return `agent-${suffix}`
  if (leads(chat, workspace) && ownsHandle(workspace, neighbors)) return workspace.handle
  return `${workspace.handle}-${suffix}`
}

const leads = (chat: SessionSummary, workspace: Workspace): boolean =>
  workspace.mainSessionId === undefined || sameId(workspace.mainSessionId, chat.id)

const ownsHandle = (workspace: Workspace, { bots, workspaces }: FeedNeighbors): boolean =>
  !bots.some((bot) => botHandle(bot) === workspace.handle) &&
  !workspaces.some((other) => other.handle === workspace.handle && isOlder(other, workspace))

const isOlder = (left: Workspace, right: Workspace): boolean =>
  `${left.createdAt} ${left.id}` < `${right.createdAt} ${right.id}`
