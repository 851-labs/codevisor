import type { RunnerChatStartCommand, SessionSummary } from "@codevisor/api"
import { createChatItem } from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import { Effect } from "effect"

import type { CloudEnv } from "../env.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { withCurrentMode } from "./chat-mode.js"
import { renderTouchedItems } from "./chat-render.js"
import { afterCommit } from "./chat-routes.js"
import {
  insertSession,
  saveSessionValues,
  sessionSummary,
  type LoadedSession,
  type SessionAccess
} from "./machine-session.js"
import { postgresChatRows, type ChatRecord } from "./postgres-chat-rows.js"
import { assertOpenAgent } from "./runner-agent-archive.js"
import { assignedSession, type AssignedSession } from "./runner-agent-assignment.js"
import { copyForkTranscript } from "./runner-fork-transcript.js"

interface RunnerFork {
  readonly session: SessionSummary
  readonly sourceAssignmentId: string
  readonly start: typeof RunnerChatStartCommand.Type
}

export const forkRunnerSession = async (
  env: CloudEnv,
  request: Request,
  access: SessionAccess
): Promise<RunnerFork> => {
  const { chat, response } = await env.DB.transaction((tx) => createFork(tx, access))
  await afterCommit(env, request, chat, access.cipher, chat.revision, undefined)
  return response
}

const createFork = async (tx: CloudQueries, access: SessionAccess) => {
  const source = await assignedSession(tx, access)
  assertForkable(source)

  const target = { ...access, chatId: crypto.randomUUID().toUpperCase() }
  const summary = forkSummary(source, target.chatId)
  const chat = await insertSession(tx, target, summary, source.checkout.cwd, source.workspaceId)
  if (!chat) throw new SandboxFailure(409, "Couldn't create a fork of this chat")

  await copyForkTranscript(tx, source, target.chatId)
  await appendMarker(tx, source, chat, summary.createdAt)

  const fork = await assignedSession(tx, target)
  await saveSessionValues(tx, target, { ...fork.values, titleIsUserSet: true })
  const session = sessionSummary(fork)
  await recordCreation(tx, fork, session)
  return {
    chat: fork.chat,
    response: { session, sourceAssignmentId: source.runnerStart.commandId, start: fork.runnerStart }
  }
}

const assertForkable = ({ chat, session, harnessId }: AssignedSession) => {
  assertOpenAgent(session)
  if (harnessId !== "codex") throw new SandboxFailure(409, "This agent can't fork chats")

  const working = chat.turnLive || chat.livePromptId !== null
  if (working)
    throw new SandboxFailure(409, "Wait for the agent to finish before forking this chat")
  if (!chat.nextPosition) throw new SandboxFailure(409, "Send a message before forking this chat")
}

const suffix = " (fork)"

const forkSummary = (
  { chat, session, runnerStart, workspaceId }: AssignedSession,
  id: string
): SessionSummary => ({
  id,
  serverId: chat.deviceId,
  projectId: session.projectId,
  workspaceId,
  harnessId: session.harnessId,
  harnessAccountId: session.harnessAccountId,
  worktreeName: session.worktreeName,
  configSelections: withCurrentMode({
    attention: chat.attention,
    choices: runnerStart.configSelections
  }),
  title: session.title.endsWith(suffix) ? session.title : session.title + suffix,
  origin: "codevisor",
  createdAt: new Date().toISOString(),
  createdBy: "user",
  forkedFromAgentId: chat.chatId,
  forkedFromAgentMachineId: chat.deviceId
})

const appendMarker = (
  tx: CloudQueries,
  source: LoadedSession,
  chat: ChatRecord,
  createdAt: string
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const rows = postgresChatRows(tx, source.cipher, chat)
      const id = yield* createChatItem(rows, "user", createdAt, {
        position: source.chat.nextPosition,
        text: `Forked from ${source.session.title}`,
        status: "complete"
      })
      const marker = yield* rows.item(id)
      if (!marker) throw new Error("Couldn't create the fork marker")

      yield* rows.putItem({ ...marker, origin: "fork" })
      yield* rows.nextRevision
      yield* renderTouchedItems(tx, source.cipher, rows)
    })
  )

const recordCreation = async (tx: CloudQueries, fork: LoadedSession, session: SessionSummary) => {
  const { chat, cipher } = fork
  const rows = postgresChatRows(tx, cipher, chat)
  const event = rows.insertEvent({
    session_id: chat.chatId,
    revision: chat.revision,
    global_event_id: null,
    server_id: chat.deviceId,
    kind: "session.created",
    created_at: session.createdAt,
    payload: JSON.stringify(session),
    chat_item_id: null
  })
  await Effect.runPromise(Effect.andThen(event, rows.flush))
}
