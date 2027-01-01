import {
  TranscriptPage,
  type OpenSessionRequest,
  type SessionSummary,
  type UpdateSessionRequest
} from "@codevisor/api"
import { pendingQuestionFromRaw } from "@codevisor/chat-store"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import {
  cloudChat,
  cloudChatEvent,
  runnerWorkspace,
  sandboxRecord
} from "@codevisor/cloud-db/schema"
import { and, asc, eq, gt, sql } from "drizzle-orm"
import { Schema } from "effect"

import type { AuthenticatedMachine } from "../machine-auth.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { CLOUD_CREATOR } from "../sandboxes/manager-deps.js"
import { parseStoredSandbox } from "../sandboxes/records.js"
import { pinnedRunnerHarness, type RunnerHarness } from "../sandboxes/runner-setup.js"
import { attentionSummary } from "./chat-attention.js"
import { startAttention } from "./chat-mode.js"
import { chatPage } from "./chat-read-routes.js"
import type { ChatValues } from "./chat-unit.js"
import { followSandbox } from "./follow-sandbox.js"
import { decodeChatValues, initialChatValues } from "./postgres-chat-rows.js"

export interface SessionAccess extends AuthenticatedMachine {
  readonly chatId: string
  readonly cipher: ChatCipher
}

export interface WorkspaceRunner {
  readonly harnessId: RunnerHarness
  readonly accountId: string
}

interface AssignedWorkspace {
  readonly id: string
  readonly sandboxId: string
  readonly record: string
}

export const assignedWorkspace = async (
  tx: CloudQueries,
  userId: string,
  deviceId: string,
  workspaceId?: string
): Promise<AssignedWorkspace | undefined> => {
  const query = tx
    .select({ id: runnerWorkspace.id, sandboxId: sandboxRecord.id, record: sandboxRecord.record })
    .from(runnerWorkspace)
    .innerJoin(
      sandboxRecord,
      and(eq(sandboxRecord.userId, userId), eq(runnerWorkspace.sandboxId, sandboxRecord.id))
    )
    .where(
      and(
        eq(runnerWorkspace.userId, userId),
        workspaceId === undefined ? undefined : eq(runnerWorkspace.id, workspaceId),
        sql`${sandboxRecord.record}::jsonb->>'deviceId' = ${deviceId}`
      )
    )
  if (workspaceId !== undefined) return (await query.for("share"))[0]
  return (await query)[0]
}

export const workspaceRunner = (
  workspace: AssignedWorkspace | undefined,
  projectId: string
): WorkspaceRunner | undefined => {
  if (!workspace) return undefined
  const sandbox = parseStoredSandbox(workspace.record)
  if (!sandbox.runner) return undefined

  const running =
    sandbox.id === workspace.sandboxId &&
    sandbox.workspaceId === workspace.id &&
    sandbox.createdOn === CLOUD_CREATOR &&
    sandbox.state === "ready" &&
    !sandbox.cancelled &&
    sandbox.power !== "paused" &&
    !sandbox.replacingDevice &&
    (sandbox.remoteProjectId ?? sandbox.runner.projectId).toLowerCase() === projectId.toLowerCase()
  if (!running) return undefined
  return { harnessId: pinnedRunnerHarness(sandbox), accountId: sandbox.runner.accountId }
}

const createIfMissing = async (
  tx: CloudQueries,
  access: SessionAccess,
  request: OpenSessionRequest
) => {
  const { chatId, userId, deviceId } = access
  const { session, project } = request
  if (session.id !== chatId || (project?.id !== undefined && project.id !== session.projectId)) {
    throw new SandboxFailure(400, "The session and project IDs must match")
  }
  if (!project) return undefined
  if (!project.folderPath || !session.projectId) throw new SandboxFailure(400, "Choose a project")

  const workspace = await assignedWorkspace(tx, userId, deviceId)
  const runner = workspaceRunner(workspace, session.projectId)
  if (workspace && session.harnessId !== runner?.harnessId) return undefined

  const summary: SessionSummary = {
    id: chatId,
    serverId: deviceId,
    projectId: session.projectId,
    harnessId: session.harnessId,
    ...(runner?.harnessId === "claude-code" && { harnessAccountId: runner.accountId }),
    title: session.title ?? "New Chat",
    configSelections: session.configSelections,
    origin: session.origin ?? "codevisor",
    workspaceId: workspace?.id ?? session.workspaceId,
    worktreeName: session.worktreeName,
    createdAt: session.createdAt ?? new Date().toISOString()
  }
  return insertSession(tx, access, summary, project.folderPath, workspace?.id)
}

export const insertSession = async (
  tx: CloudQueries,
  access: SessionAccess,
  summary: SessionSummary,
  cwd: string,
  workspaceId: string | undefined
) => {
  const { chatId, userId, deviceId, cipher } = access
  const now = Date.now()
  const settings = initialChatValues({
    type: "start",
    commandId: crypto.randomUUID(),
    harnessId: summary.harnessId,
    cwd,
    ...(summary.configSelections ? { configSelections: summary.configSelections } : {})
  })
  const sealedValues = await sealSessionValues(cipher, chatId, { ...settings, session: summary })
  const [inserted] = await tx
    .insert(cloudChat)
    .values({
      chatId,
      userId,
      deviceId,
      harnessId: summary.harnessId,
      workspaceId,
      updatedAt: now,
      sealedValues,
      ...startAttention(summary.configSelections)
    })
    .onConflictDoNothing()
    .returning()
  return inserted
}

export const openMachineSession = async (
  tx: CloudQueries,
  access: SessionAccess,
  request: OpenSessionRequest,
  key: Uint8Array
) => {
  const { chatId, userId, deviceId, cipher } = access
  const inserted = await createIfMissing(tx, access, request)
  if (inserted) return { loaded: await decodeSession(access, inserted) }
  const [existing] = await tx
    .select()
    .from(cloudChat)
    .where(and(eq(cloudChat.chatId, chatId), eq(cloudChat.userId, userId)))
    .for("update")
  if (!existing || existing.deviceId === deviceId)
    return { loaded: await decodeSession(access, existing) }
  const moved = await followSandbox(tx, existing, cipher, key, deviceId)
  if (!moved) throw new SandboxFailure(404, "No such chat on this machine")
  return { loaded: await loadSession(tx, access, "share"), moved }
}

export const loadSession = async (
  tx: CloudQueries,
  access: SessionAccess,
  lock: "share" | "update"
) => {
  const [chat] = await sessionRow(tx, access).for(lock)
  return decodeSession(access, chat)
}

export const readSession = async (tx: CloudQueries, access: SessionAccess) => {
  const [chat] = await sessionRow(tx, access)
  return decodeSession(access, chat)
}

const sessionRow = (tx: CloudQueries, { chatId, userId, deviceId }: SessionAccess) =>
  tx
    .select()
    .from(cloudChat)
    .where(
      and(
        eq(cloudChat.chatId, chatId),
        eq(cloudChat.userId, userId),
        eq(cloudChat.deviceId, deviceId)
      )
    )

const savedSession = async (cipher: ChatCipher, chat: typeof cloudChat.$inferSelect) => {
  if (!chat.sealedValues) return undefined
  const values = decodeChatValues(
    await cipher.open(chatAddress(chat.chatId, "values"), chat.sealedValues)
  )
  const { session, runnerStart } = values
  if (!session || !runnerStart) return undefined
  return { chat, values, session, runnerStart, cipher }
}

const decodeSession = async (
  { cipher }: SessionAccess,
  chat: typeof cloudChat.$inferSelect | undefined
) => {
  if (!chat?.sealedValues) throw new SandboxFailure(404, "No such chat on this machine")
  const loaded = await savedSession(cipher, chat)
  if (!loaded) throw new SandboxFailure(409, "This chat has no saved project")
  return loaded
}

export type LoadedSession = Awaited<ReturnType<typeof loadSession>>

export const sealSessionValues = (cipher: ChatCipher, chatId: string, values: ChatValues) =>
  cipher.seal(chatAddress(chatId, "values"), JSON.stringify(values))

export const saveSessionValues = async (
  tx: CloudQueries,
  { chatId, cipher }: SessionAccess,
  values: ChatValues
) => {
  const sealedValues = await sealSessionValues(cipher, chatId, values)
  await tx.update(cloudChat).set({ sealedValues }).where(eq(cloudChat.chatId, chatId))
}

const assertSessionBinding = (loaded: LoadedSession, update: UpdateSessionRequest) => {
  const { session } = loaded
  const workspaceId = loaded.chat.workspaceId ?? session.workspaceId
  if (
    (update.workspaceId !== undefined &&
      update.workspaceId.toLowerCase() !== workspaceId?.toLowerCase()) ||
    (update.projectId !== undefined &&
      update.projectId.toLowerCase() !== session.projectId.toLowerCase()) ||
    (update.harnessId !== undefined && update.harnessId !== session.harnessId)
  )
    throw new SandboxFailure(409, "This session is bound to its sandbox workspace and harness")
}

export const hasPlaceholderTitle = ({ values, session }: LoadedSession) =>
  !values.titleIsUserSet && ["", "New Chat", "New Session"].includes(session.title)

export const updateMachineSession = (
  loaded: LoadedSession,
  update: UpdateSessionRequest
): LoadedSession => {
  assertSessionBinding(loaded, update)
  const { values, session } = loaded
  const fallback = update.titleIntent === "fallback"
  const keepTitle = fallback && !hasPlaceholderTitle(loaded)
  const title = keepTitle ? session.title : (update.title ?? session.title)
  const renamed =
    update.title !== undefined &&
    !fallback &&
    (update.titleIntent === "rename" || title !== session.title)
  const changedTitle = title !== session.title || (renamed && !values.titleIsUserSet)
  if (!changedTitle && !update.labels) return loaded

  const updated = { ...session, title, labels: update.labels ?? session.labels }
  return {
    ...loaded,
    session: updated,
    values: {
      ...values,
      session: updated,
      titleIsUserSet: renamed || !!values.titleIsUserSet,
      values: changedTitle ? { ...values.values, workspaceName: null } : values.values
    }
  }
}

export const sessionSummary = (loaded: LoadedSession): SessionSummary => {
  const { chat, session, runnerStart } = loaded
  return {
    ...session,
    ...(chat.nextPosition > 0 && { agentSessionId: session.agentSessionId ?? chat.chatId }),
    serverId: chat.deviceId,
    ...(session.createdByAgentId && { createdByAgentMachineId: chat.deviceId }),
    workspaceId: chat.workspaceId ?? session.workspaceId,
    cwd: runnerStart.cwd,
    configSelections: runnerStart.configSelections,
    updatedAt: new Date(chat.updatedAt).toISOString(),
    ...sessionAttention(loaded)
  }
}

const actionKind = (
  question: string | null | undefined,
  plan: boolean
): SessionSummary["actionRequiredKind"] => {
  if (!question) return plan ? "planApproval" : undefined
  const specs = pendingQuestionFromRaw(question)?.questions
  const approval = specs?.length && specs.every((spec) => spec.isApproval)
  return approval ? "approval" : "question"
}

const sessionAttention = ({ chat, values }: LoadedSession) => {
  const attention = attentionSummary(chat.attention, chat.lastSeenRevision)
  const actionRequiredKind = actionKind(
    values.values.pendingQuestion,
    attention.pendingPlanApproval
  )
  const unreadCount = Math.max(attention.unread, values.values.manuallyUnread === "1" ? 1 : 0)
  const sidebarState = (): SessionSummary["sidebarState"] => {
    if (actionRequiredKind) return "waitingForUser"
    if (chat.livePromptId || attention.working) return "inProgress"
    if (attention.errored) return "errored"
    if (unreadCount) return "unread"
    return "idle"
  }
  const state = sidebarState()
  const workingStartedAt =
    state === "inProgress" && chat.currentItemId ? values.values.workingStartedAt : null
  return {
    latestAttentionSequence: attention.revision,
    lastSeenAttentionSequence: attention.lastSeenRevision,
    unreadCount,
    hasUnreadError: attention.errored && attention.unread > 0,
    actionRequired: actionRequiredKind !== undefined,
    actionRequiredKind,
    pendingPlanApproval: attention.pendingPlanApproval,
    lastTurnFailure: attention.lastTurnFailure,
    sidebarState: state,
    workingStartedAt: workingStartedAt ?? undefined
  }
}

export const workspaceName = ({ values, session }: LoadedSession) => ({
  name: values.values.workspaceName ?? session.title,
  hasCustomName: !!values.titleIsUserSet
})

const projectSessions = async (tx: CloudQueries, access: SessionAccess) => {
  const { userId, deviceId, chatId: projectId } = access
  const workspaceId = (await assignedWorkspace(tx, userId, deviceId))?.id
  if (!workspaceId) return []
  const chats = await tx
    .select()
    .from(cloudChat)
    .where(
      and(
        eq(cloudChat.userId, userId),
        eq(cloudChat.workspaceId, workspaceId),
        eq(cloudChat.deviceId, deviceId)
      )
    )
    .orderBy(asc(cloudChat.chatId))
  const loaded = await Promise.all(chats.map((chat) => savedSession(access.cipher, chat)))
  return loaded
    .filter((session) => session !== undefined)
    .filter(({ session }) => session.projectId.toLowerCase() === projectId.toLowerCase())
    .toSorted((a, b) => a.session.createdAt.localeCompare(b.session.createdAt))
}

const mainSession = (sessions: readonly LoadedSession[]) => {
  const roots = sessions.filter(({ session }) => !session.createdByAgentId)
  const named = roots.find(({ chat, values }) => values.values.mainWorkspaceId === chat.workspaceId)
  return named ?? roots.find(({ session }) => !session.forkedFromAgentId) ?? roots[0]
}

export const loadWorkspaceMain = async (tx: CloudQueries, access: SessionAccess, id: string) => {
  const main = mainSession(await projectSessions(tx, access))
  if (!main || main.chat.workspaceId?.toLowerCase() !== id.toLowerCase())
    throw new SandboxFailure(404, "No such workspace on this machine")

  const locked = await loadSession(tx, { ...access, chatId: main.chat.chatId }, "update")
  if (locked.chat.workspaceId !== main.chat.workspaceId)
    throw new SandboxFailure(409, "This chat moved to another workspace")
  return locked
}

export const machineNavigation = async (tx: CloudQueries, access: SessionAccess) => {
  const sessions = await projectSessions(tx, access)
  const main = mainSession(sessions)
  return sessions.map((loaded) => ({
    ...sessionSummary(loaded),
    projectId: access.chatId,
    ...(loaded === main && { workspace: workspaceName(loaded) })
  }))
}

const transcriptPage = Schema.decodeUnknownSync(TranscriptPage)
const parsed = (value: string | null | undefined): unknown =>
  value ? JSON.parse(value) : undefined

export const sessionTranscript = async (
  tx: CloudQueries,
  { chat, values, cipher }: LoadedSession,
  before?: string,
  limit?: string
) => {
  const page = await chatPage(tx, chat, before, limit)
  const open = async (kind: string, key: string, sealed: string) =>
    parsed(await cipher.open(chatAddress(chat.chatId, kind, key), sealed))
  const items = await Promise.all(
    page.items.map((row) => open("rendered", row.itemId, row.rendered!))
  )
  const stateUpdates = await Promise.all(
    page.stateUpdates.map((row) => open("state", row.stateKey, row.sealed))
  )
  const usage = Object.fromEntries(
    Object.entries(values.usage).filter(([, value]) => value !== null)
  )
  return transcriptPage({
    items,
    stateUpdates,
    setupActivities: [],
    eventCursor: page.revision,
    hasNewer: before !== undefined,
    hasMore: page.nextBefore !== undefined,
    nextBefore: page.nextBefore?.toString(),
    pendingPlanApproval: page.attention.pendingPlanApproval,
    pendingQuestion: parsed(values.values.pendingQuestion),
    sessionPlan: parsed(values.values.sessionPlan),
    backgroundTasks: parsed(values.values.backgroundTasks),
    goal: parsed(values.values.goalState),
    usage: Object.keys(usage).length > 0 ? usage : undefined
  })
}

const storedEvent = Schema.decodeUnknownSync(
  Schema.Struct({ payload: Schema.String, serverId: Schema.String })
)

export const sessionEvents = async (
  tx: CloudQueries,
  { chat, cipher }: LoadedSession,
  since: number
) => {
  if (!Number.isSafeInteger(since) || since < 0)
    throw new SandboxFailure(400, "Invalid event cursor")
  const { chatId, revision } = chat
  if (since >= revision) return { revision, events: [] }
  const rows = await tx
    .select()
    .from(cloudChatEvent)
    .where(and(eq(cloudChatEvent.chatId, chatId), gt(cloudChatEvent.revision, since)))
    .orderBy(asc(cloudChatEvent.revision))
    .limit(64)
  const events = await Promise.all(
    rows.map(async (row) => {
      const raw = await cipher.open(chatAddress(chatId, "event", row.revision), row.sealed)
      const { payload, serverId } = storedEvent(JSON.parse(raw))
      return {
        id: row.revision,
        subjectRevision: row.revision,
        subjectId: chatId,
        serverId,
        kind: row.kind,
        createdAt: row.createdAt,
        payload: parsed(payload)
      }
    })
  )
  return { revision, events }
}
