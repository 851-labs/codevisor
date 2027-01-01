import { sentByAgentFields, type AgentSummary, type SessionSummary } from "@codevisor/api"
import { agentStateOf, agentStatus } from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import { Effect } from "effect"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { sandboxServices } from "../sandboxes/services.js"
import { requireConsent } from "../sandboxes/settings-routes.js"
import { childChoices } from "./chat-mode.js"
import { sendChatPrompt } from "./chat-prompt-routes.js"
import { afterCommit } from "./chat-routes.js"
import { cloudAgentHost } from "./cloud-agent-host.js"
import {
  insertSession,
  loadSession,
  machineNavigation,
  readSession,
  sessionEvents,
  sessionSummary,
  type LoadedSession,
  type SessionAccess
} from "./machine-session.js"
import { agentAccount, missingAccount } from "./runner-agent-access.js"
import { archiveChild, assertOpenAgent } from "./runner-agent-archive.js"
import {
  agentCheckout,
  assignedChild,
  assignedSession,
  checkoutKind,
  directChild,
  runnerHarness,
  type AssignedSession
} from "./runner-agent-assignment.js"

export { claudeToken, runnerAgentAccess } from "./runner-agent-access.js"

const prompt = z.string().trim().min(1).max(1_000_000)
const start = z.strictObject({
  action: z.literal("start"),
  title: z.string().trim().min(1).max(200),
  prompt,
  checkout: z.enum(["shared", "worktree"]).default("shared"),
  harness: runnerHarness.default("claude-code"),
  model: z.string().trim().min(1).max(128).optional(),
  mode: z.string().trim().min(1).max(128).optional(),
  labels: z.record(z.string(), z.string()).optional()
})
const operation = z.discriminatedUnion("action", [
  start,
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("status"), agentId: z.uuid() }),
  z.strictObject({ action: z.literal("message"), agentId: z.uuid(), prompt })
])

export const runnerAgents = async (
  env: CloudEnv,
  request: Request,
  access: SessionAccess,
  raw: unknown
) => {
  const parsed = operation.safeParse(raw)
  if (!parsed.success) throw new SandboxFailure(400, "Invalid agent request")
  const input = parsed.data
  const services = sandboxServices(env)
  await requireConsent(services, access.userId)

  const account =
    input.action === "start" && (await agentAccount(services, access.userId, input.harness))
  const result = await env.DB.transaction(async (tx) => {
    const parent = await assignedSession(tx, access)
    assertOpenAgent(parent.session)
    if (input.action === "list") return { response: await listChildren(tx, access, parent) }
    if (input.action === "start") {
      if (!account) throw missingAccount(input.harness)
      const child = await startChild(tx, access, parent, input, account.accountId)
      return sendToChild(tx, access, child, input.prompt)
    }

    const lock = input.action === "status" ? "share" : "update"
    const child = await loadChild(tx, access, parent, input.agentId, lock)
    if (input.action === "status") return { response: await runnerAgentStatus(tx, child) }
    return sendToChild(tx, access, child, input.prompt)
  })
  if ("sent" in result) {
    const rejected = await afterCommit(
      env,
      request,
      result.chat,
      access.cipher,
      result.sent.revision,
      result.sent.command,
      true
    )
    if (rejected) return { ...result.response, delivered: "queued" }
  }
  return result.response
}

export const runnerAgentStatus = async (tx: CloudQueries, child: LoadedSession) => {
  const { chat, cipher, session } = child
  const status = await Effect.runPromise(agentStatus(cloudAgentHost(tx, cipher, chat), chat.chatId))
  const response = {
    ...status,
    title: session.title,
    ...(session.createdByAgentId && agentInfo(sessionSummary(child))),
    ...(session.isArchived && { archived: true })
  }
  if (status.state !== "errored") return response
  const { events } = await sessionEvents(tx, child, Math.max(0, chat.revision - 16))
  const error = events.findLast((event) => event.kind === "session.error")
  const parsed = z.object({ message: z.string() }).safeParse(error?.payload)
  if (!parsed.success) return response
  return { ...response, error: parsed.data.message }
}

export const archiveRunnerAgent = async (
  tx: CloudQueries,
  access: SessionAccess,
  callerAgentId?: string
) => {
  const { createdByAgentId: chatId } = (await readSession(tx, access)).session
  if (!chatId) throw new SandboxFailure(403, "Only child agents can be archived here.")
  if (callerAgentId !== undefined && callerAgentId.toUpperCase() !== chatId.toUpperCase())
    throw noSuchAgent()

  const parent = await assignedSession(tx, { ...access, chatId })
  const child = await loadSession(tx, access, "update")
  if (!assignedChild(parent, child))
    throw new SandboxFailure(403, "This agent belongs to another workspace")
  if (callerAgentId !== undefined) assertOpenAgent(parent.session)
  return archiveChild(tx, child)
}

const noSuchAgent = () => new SandboxFailure(404, "No such agent for this chat")

const agentInfo = (session: SessionSummary) => ({
  agentId: session.id,
  title: session.title,
  harness: session.harnessId,
  model: session.configSelections?.model,
  labels: session.labels,
  checkout: checkoutKind(session),
  cwd: session.cwd,
  projectId: session.projectId,
  workspaceId: session.workspaceId,
  worktreeName: session.worktreeName,
  createdByAgentId: session.createdByAgentId,
  createdByAgentMachineId: session.createdByAgentMachineId
})

const listChildren = async (tx: CloudQueries, access: SessionAccess, parent: AssignedSession) => {
  const chats = await machineNavigation(tx, { ...access, chatId: parent.session.projectId })
  const visible = (chat: SessionSummary) => !chat.isArchived && directChild(parent, chat)
  return chats.filter(visible).map(listedAgent)
}

const listedAgent = (session: SessionSummary) =>
  ({
    ...agentInfo(session),
    updatedAt: session.updatedAt,
    state: agentStateOf({
      working: session.sidebarState === "inProgress",
      needsUser: session.sidebarState === "waitingForUser",
      errored: session.sidebarState === "errored"
    })
  }) satisfies AgentSummary

const startChild = async (
  tx: CloudQueries,
  access: SessionAccess,
  parent: AssignedSession,
  input: z.infer<typeof start>,
  accountId: string
) => {
  const id = crypto.randomUUID().toUpperCase()
  const checkout = agentCheckout(parent.checkout, id, input.checkout)
  const sameHarness = input.harness === parent.harnessId
  const configSelections = childChoices(
    { attention: parent.chat.attention, choices: parent.runnerStart.configSelections },
    { model: input.model, mode: input.mode },
    sameHarness
  )
  const session: SessionSummary = {
    id,
    serverId: access.deviceId,
    projectId: parent.session.projectId,
    workspaceId: parent.workspaceId,
    title: input.title,
    createdAt: new Date().toISOString(),
    origin: "codevisor",
    harnessId: input.harness,
    harnessAccountId: accountId,
    createdBy: "agent",
    createdByAgentId: parent.chat.chatId,
    createdByAgentMachineId: access.deviceId,
    worktreeName: checkout.worktreeName,
    labels: input.labels,
    ...(configSelections && { configSelections })
  }
  const child = { ...access, chatId: id }
  const inserted = await insertSession(tx, child, session, checkout.cwd, parent.workspaceId)
  if (!inserted) throw new SandboxFailure(409, "Couldn't create a new agent")
  return loadChild(tx, access, parent, id, "update")
}

const loadChild = async (
  tx: CloudQueries,
  access: SessionAccess,
  parent: AssignedSession,
  agentId: string,
  lock: "share" | "update"
) => {
  const chatId = agentId.toUpperCase()
  if (chatId === access.chatId.toUpperCase()) throw noSuchAgent()
  const child = await loadSession(tx, { ...access, chatId }, lock)
  if (!assignedChild(parent, child)) throw noSuchAgent()
  return child
}

const sendToChild = async (
  tx: CloudQueries,
  access: SessionAccess,
  child: LoadedSession,
  text: string
) => {
  assertOpenAgent(child.session)
  const promptId = crypto.randomUUID()
  const sender = { agentId: access.chatId, machineId: access.deviceId }
  const message = { text, ...sentByAgentFields(sender) }
  const sent = await Effect.runPromise(
    sendChatPrompt(tx, access.cipher, child.chat, promptId, message)
  )
  return {
    sent,
    chat: child.chat,
    response: {
      ...agentInfo(sessionSummary(child)),
      delivered: sent.command?.promptId === promptId ? "sent" : "queued"
    }
  }
}
