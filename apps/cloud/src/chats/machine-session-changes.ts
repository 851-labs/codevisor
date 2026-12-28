import type { UpdateSessionRequest } from "@codevisor/api"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChat } from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"

import type { CloudEnv } from "../env.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { decodeAttention, encodeAttention } from "./chat-attention.js"
import { afterCommit } from "./chat-routes.js"
import {
  hasPlaceholderTitle,
  loadSession,
  loadWorkspaceMain,
  sealSessionValues,
  sessionSummary,
  updateMachineSession,
  workspaceName,
  type LoadedSession,
  type SessionAccess
} from "./machine-session.js"
import { postgresChatRows } from "./postgres-chat-rows.js"

export const RenameWorkspace = Schema.Struct({
  workspaceId: Schema.String,
  name: Schema.String,
  hasCustomName: Schema.optional(Schema.Boolean)
})

type AttentionChange =
  | { readonly kind: "read"; readonly throughSequence: number }
  | { readonly kind: "unread" }
  | { readonly kind: "clear-plan-approval" }

type Change =
  | AttentionChange
  | { readonly kind: "rename-workspace"; readonly rename: typeof RenameWorkspace.Type }
  | { readonly kind: "update"; readonly update: UpdateSessionRequest }

type SessionEvent = "session.updated" | "session.attention.updated"

export const changeMachineSession = async (
  env: CloudEnv,
  request: Request,
  access: SessionAccess,
  change: Change
) => {
  const { loaded, revision } = await env.DB.transaction((tx) => applyChange(tx, access, change))
  if (revision !== undefined)
    await afterCommit(env, request, loaded.chat, access.cipher, revision, undefined)

  const summary = sessionSummary(loaded)
  if (change.kind === "rename-workspace") return { ...summary, workspace: workspaceName(loaded) }
  return summary
}

const applyChange = async (tx: CloudQueries, access: SessionAccess, change: Change) => {
  if (change.kind === "rename-workspace") {
    const main = await loadWorkspaceMain(tx, access, change.rename.workspaceId)
    const updated = renameWorkspace(main, change.rename)
    return saveChange(tx, main, updated, "session.updated")
  }

  const loaded = await loadSession(tx, access, "update")
  if (change.kind === "update")
    return saveChange(tx, loaded, updateMachineSession(loaded, change.update), "session.updated")

  return saveChange(tx, loaded, changeAttention(loaded, change), "session.attention.updated")
}

const renameWorkspace = (main: LoadedSession, rename: typeof RenameWorkspace.Type) => {
  const name = rename.name.trim()
  if (!name) throw new SandboxFailure(400, "Choose a workspace name")
  if (rename.hasCustomName === false && !hasPlaceholderTitle(main)) return main

  const pinned = withValue(main, "mainWorkspaceId", main.chat.workspaceId)
  if (rename.hasCustomName === false) return withValue(pinned, "workspaceName", name)
  return updateMachineSession(pinned, { title: name, titleIntent: "rename" })
}

const withValue = (
  loaded: LoadedSession,
  key: "mainWorkspaceId" | "workspaceName" | "manuallyUnread",
  value: string | null
): LoadedSession => {
  const { values } = loaded
  if ((values.values[key] ?? null) === value) return loaded
  return { ...loaded, values: { ...values, values: { ...values.values, [key]: value } } }
}

const changeAttention = (loaded: LoadedSession, change: AttentionChange): LoadedSession => {
  switch (change.kind) {
    case "unread":
      return withValue(loaded, "manuallyUnread", "1")
    case "read":
      return markRead(loaded, change.throughSequence)
    case "clear-plan-approval":
      return clearPlanApproval(loaded)
  }
}

const clearPlanApproval = (loaded: LoadedSession): LoadedSession => {
  const { state, held } = decodeAttention(loaded.chat.attention)
  if (!state.pendingPlanApproval) return loaded
  const cleared = encodeAttention({ held, state: { ...state, pendingPlanApproval: false } })
  return { ...loaded, chat: { ...loaded.chat, ...cleared } }
}

const markRead = (loaded: LoadedSession, throughSequence: number): LoadedSession => {
  if (!Number.isSafeInteger(throughSequence) || throughSequence < 0)
    throw new SandboxFailure(400, "Invalid read cursor")

  const read = withValue(loaded, "manuallyUnread", null)
  const { chat } = read
  const { state, held } = decodeAttention(chat.attention)
  const lastSeenRevision = Math.max(
    chat.lastSeenRevision,
    Math.min(throughSequence, state.revision)
  )
  const acknowledge = state.errored && throughSequence >= state.revision
  if (lastSeenRevision === chat.lastSeenRevision && !acknowledge) return read

  const cleared = acknowledge && encodeAttention({ held, state: { ...state, errored: false } })
  return { ...read, chat: { ...chat, ...cleared, lastSeenRevision } }
}

const saveChange = async (
  tx: CloudQueries,
  before: LoadedSession,
  updated: LoadedSession,
  kind: SessionEvent
) => {
  if (before === updated) return { loaded: before, revision: undefined }

  const { chat, cipher, values } = updated
  const revision = chat.revision + 1
  const changes = {
    revision,
    lastSeenRevision: chat.lastSeenRevision,
    attention: chat.attention,
    attentionSettleAt: chat.attentionSettleAt,
    ...(kind === "session.updated" && { updatedAt: Date.now() }),
    ...(values !== before.values && {
      sealedValues: await sealSessionValues(cipher, chat.chatId, values)
    })
  }
  await tx.update(cloudChat).set(changes).where(eq(cloudChat.chatId, chat.chatId))
  const loaded = { ...updated, chat: { ...chat, ...changes } }
  await appendSummary(tx, loaded, kind)
  return { loaded, revision }
}

const appendSummary = async (tx: CloudQueries, loaded: LoadedSession, kind: SessionEvent) => {
  const { chat, cipher } = loaded
  const rows = postgresChatRows(tx, cipher, chat)
  const event = rows.insertEvent({
    session_id: chat.chatId,
    revision: chat.revision,
    global_event_id: null,
    server_id: chat.deviceId,
    kind,
    created_at: new Date().toISOString(),
    payload: JSON.stringify(sessionSummary(loaded)),
    chat_item_id: null
  })
  await Effect.runPromise(Effect.andThen(event, rows.flush))
}
