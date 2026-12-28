import type { SessionSummary } from "@codevisor/api"
import type { CloudQueries } from "@codevisor/cloud-db"

import { SandboxFailure } from "../sandboxes/errors.js"
import { loadSession, type LoadedSession, type SessionAccess } from "./machine-session.js"

export const usesAgentAccount = (session: SessionSummary) =>
  !!session.createdByAgentId || !!agentForkSourceId(session)

export const assignedForkSource = async (
  tx: CloudQueries,
  access: SessionAccess,
  fork: LoadedSession,
  seen: Set<string>
): Promise<LoadedSession | undefined> => {
  const chatId = agentForkSourceId(fork.session)
  if (!chatId) return undefined

  seen.add(fork.chat.chatId)
  if (seen.has(chatId)) throw invalidFork()

  const source = await loadSession(tx, { ...access, chatId }, "share")
  if (!sameAssignment(source, fork)) throw invalidFork()
  return source
}

const agentForkSourceId = (session: SessionSummary) =>
  session.harnessAccountId && session.forkedFromAgentId

const invalidFork = () => new SandboxFailure(403, "This fork doesn't belong to its source checkout")

const sameAssignment = (source: LoadedSession, fork: LoadedSession) =>
  fork.session.createdBy === "user" &&
  !fork.session.createdByAgentId &&
  fork.session.harnessId === "codex" &&
  fork.session.workspaceId === fork.chat.workspaceId &&
  source.chat.workspaceId === fork.chat.workspaceId &&
  source.session.id === source.chat.chatId &&
  source.chat.harnessId === "codex" &&
  source.session.harnessId === "codex" &&
  source.runnerStart.harnessId === "codex" &&
  source.session.projectId === fork.session.projectId &&
  source.session.harnessAccountId === fork.session.harnessAccountId &&
  source.session.worktreeName === fork.session.worktreeName &&
  source.runnerStart.cwd === fork.runnerStart.cwd &&
  usesAgentAccount(source.session)
