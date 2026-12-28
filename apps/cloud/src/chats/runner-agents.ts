import { agentStatus } from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import { Effect } from "effect"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import { machineEnvironment } from "../sandboxes/environment.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { CLOUD_CREATOR } from "../sandboxes/manager.js"
import { parseStoredSandbox } from "../sandboxes/records.js"
import { runnerAccount } from "../sandboxes/runner-setup.js"
import { sandboxServices, type SandboxServices } from "../sandboxes/services.js"
import { requireConsent } from "../sandboxes/settings-routes.js"
import { issueSandboxToken } from "../sandboxes/token-routes.js"
import { sendChatPrompt } from "./chat-prompt-routes.js"
import { afterCommit } from "./chat-routes.js"
import { cloudAgentHost } from "./cloud-agent-host.js"
import {
  assignedWorkspace,
  insertSession,
  loadSession,
  machineNavigation,
  sessionEvents,
  type SessionAccess
} from "./machine-session.js"
import { archiveChild, assertOpenAgent } from "./runner-agent-archive.js"

const prompt = z.string().trim().min(1).max(1_000_000)
const start = z.strictObject({
  action: z.literal("start"),
  title: z.string().trim().min(1).max(200),
  prompt,
  checkout: z.enum(["shared", "worktree"]),
  model: z.string().trim().min(1).max(128).optional()
})
const operation = z.discriminatedUnion("action", [
  start,
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("status"), agentId: z.uuid() }),
  z.strictObject({ action: z.literal("message"), agentId: z.uuid(), prompt })
])

const claudeAccount = (services: SandboxServices, userId: string, pinned?: string) =>
  runnerAccount(machineEnvironment(services.store, userId), "claude-code", pinned)

const missingAccount = () =>
  new SandboxFailure(409, "Connect Claude Code and sync its sign-in to use it in this sandbox.")

type Loaded = Awaited<ReturnType<typeof loadSession>>

const parentSession = async (tx: CloudQueries, access: SessionAccess) => {
  const parent = await loadSession(tx, access, "share")
  const workspace = await assignedWorkspace(tx, access.userId, access.deviceId)
  if (
    !workspace ||
    parent.chat.workspaceId !== workspace.id ||
    parent.session.harnessId !== "codex" ||
    parent.session.createdByAgentId
  )
    throw new SandboxFailure(403, "Only a Codex chat in this workspace can start a Claude agent")
  const sandbox = parseStoredSandbox(workspace.record)
  if (
    !sandbox.runner ||
    sandbox.createdOn !== CLOUD_CREATOR ||
    sandbox.state !== "ready" ||
    sandbox.cancelled ||
    (sandbox.remoteProjectId ?? sandbox.runner.projectId).toLowerCase() !==
      parent.session.projectId.toLowerCase()
  )
    throw new SandboxFailure(403, "This chat isn't assigned to a running sandbox")
  return { ...parent, workspaceId: workspace.id }
}

const isChild = (parent: Loaded, child: Loaded) =>
  child.session.createdBy === "agent" &&
  child.session.createdByAgentId === parent.chat.chatId &&
  child.session.harnessId === "claude-code" &&
  child.session.projectId === parent.session.projectId &&
  child.chat.workspaceId === parent.chat.workspaceId

const startChild = async (
  tx: CloudQueries,
  access: SessionAccess,
  parent: Awaited<ReturnType<typeof parentSession>>,
  input: z.infer<typeof start>,
  accountId: string
) => {
  const id = crypto.randomUUID().toUpperCase()
  const isolated = input.checkout === "worktree"
  const cwd = isolated ? parent.runnerStart.cwd + "-worktrees/" + id : parent.runnerStart.cwd
  const session = {
    id,
    serverId: access.deviceId,
    projectId: parent.session.projectId,
    workspaceId: parent.workspaceId,
    title: input.title,
    createdAt: new Date().toISOString(),
    origin: "codevisor" as const,
    harnessId: "claude-code",
    harnessAccountId: accountId,
    createdBy: "agent" as const,
    createdByAgentId: access.chatId,
    createdByAgentMachineId: access.deviceId,
    ...(isolated && { worktreeName: "codevisor/agent-" + id }),
    ...(input.model && { configSelections: { model: input.model } })
  }
  const child = { ...access, chatId: id }
  const inserted = await insertSession(tx, child, session, cwd, parent.workspaceId)
  if (!inserted) throw new SandboxFailure(409, "Couldn't create a new Claude agent")
  return loadSession(tx, child, "update")
}

export const runnerAgentStatus = async (tx: CloudQueries, child: Loaded) => {
  const { chat, cipher, session } = child
  const status = await Effect.runPromise(agentStatus(cloudAgentHost(tx, cipher, chat), chat.chatId))
  const response = { ...status, title: session.title }
  if (status.state !== "errored") return response
  const { events } = await sessionEvents(tx, child, Math.max(0, chat.revision - 16))
  const error = events.findLast((event) => event.kind === "session.error")
  const parsed = z.object({ message: z.string() }).safeParse(error?.payload)
  if (!parsed.success) return response
  return { ...response, error: parsed.data.message }
}

const listChildren = async (tx: CloudQueries, access: SessionAccess, parent: Loaded) => {
  const chats = await machineNavigation(tx, { ...access, chatId: parent.session.projectId })
  return chats
    .filter(
      (chat) =>
        !chat.isArchived &&
        chat.createdByAgentId === access.chatId &&
        chat.harnessId === "claude-code"
    )
    .map((chat) => ({
      agentId: chat.id,
      title: chat.title,
      cwd: chat.cwd,
      worktreeName: chat.worktreeName
    }))
}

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

  const account = input.action === "start" && (await claudeAccount(services, access.userId))
  const result = await env.DB.transaction(async (tx) => {
    const parent = await parentSession(tx, access)
    if (input.action === "list") return { response: await listChildren(tx, access, parent) }
    let child: Loaded
    if (input.action === "start") {
      if (!account) throw missingAccount()
      child = await startChild(tx, access, parent, input, account.accountId)
    } else {
      if (input.agentId === access.chatId)
        throw new SandboxFailure(404, "No such Claude agent for this chat")
      child = await loadSession(
        tx,
        { ...access, chatId: input.agentId.toUpperCase() },
        input.action === "status" ? "share" : "update"
      )
    }
    if (!isChild(parent, child)) throw new SandboxFailure(404, "No such Claude agent for this chat")
    const agentId = child.chat.chatId
    const title = child.session.title
    if (input.action === "status") return { response: await runnerAgentStatus(tx, child) }
    assertOpenAgent(child.session)
    const promptId = crypto.randomUUID()
    const sent = await Effect.runPromise(
      sendChatPrompt(tx, access.cipher, child.chat, promptId, { text: input.prompt })
    )
    return {
      sent,
      chat: child.chat,
      response: {
        agentId,
        title,
        harness: "claude-code",
        cwd: child.runnerStart.cwd,
        workspaceId: parent.workspaceId,
        worktreeName: child.session.worktreeName,
        delivered: sent.command?.promptId === promptId ? "sent" : "queued"
      }
    }
  })
  if (result.sent)
    await afterCommit(
      env,
      request,
      result.chat,
      access.cipher,
      result.sent.revision,
      result.sent.command
    )
  return result.response
}

export const archiveRunnerAgent = async (
  tx: CloudQueries,
  access: SessionAccess,
  callerAgentId?: string
) => {
  const child = await loadSession(tx, access, "update")
  const chatId = child.session.createdByAgentId
  if (!chatId) throw new SandboxFailure(403, "Only child agents can be archived here.")
  if (callerAgentId !== undefined && callerAgentId.toUpperCase() !== chatId.toUpperCase())
    throw new SandboxFailure(404, "No such Claude agent for this chat")
  const parent = await parentSession(tx, { ...access, chatId })
  if (!isChild(parent, child))
    throw new SandboxFailure(403, "This agent belongs to another workspace")
  return archiveChild(tx, child)
}

export const claudeToken = async (
  env: CloudEnv,
  access: SessionAccess,
  input: { rejected?: string | undefined }
) => {
  const services = sandboxServices(env)
  await requireConsent(services, access.userId)
  const assignment = await env.DB.transaction(async (tx) => {
    const child = await loadSession(tx, access, "share")
    assertOpenAgent(child.session)
    const { createdByAgentId, harnessAccountId } = child.session
    if (!createdByAgentId || !harnessAccountId)
      throw new SandboxFailure(403, "No Claude sign-in for this chat")
    const parent = await parentSession(tx, { ...access, chatId: createdByAgentId })
    if (!isChild(parent, child))
      throw new SandboxFailure(403, "This agent belongs to another workspace")
    return { accountId: harnessAccountId, cwd: child.runnerStart.cwd }
  })
  const account = await claudeAccount(services, access.userId, assignment.accountId)
  if (!account) throw missingAccount()
  const token = await issueSandboxToken(
    env,
    services,
    access.userId,
    account.credential,
    input.rejected
  )
  if (token.harnessId !== "claude-code")
    throw new SandboxFailure(403, "Reconnect Claude Code in Codevisor")
  return { ...assignment, authMethod: token.authMethod, accessToken: token.accessToken }
}
