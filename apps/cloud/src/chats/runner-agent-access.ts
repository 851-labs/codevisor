import type { CloudEnv } from "../env.js"
import { machineEnvironment } from "../sandboxes/environment.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { runnerAccount } from "../sandboxes/runner-setup.js"
import { sandboxServices, type SandboxServices } from "../sandboxes/services.js"
import { requireConsent } from "../sandboxes/settings-routes.js"
import { issueSandboxToken } from "../sandboxes/token-routes.js"
import type { SessionAccess } from "./machine-session.js"
import { assertOpenAgent } from "./runner-agent-archive.js"
import {
  assignedSession,
  type AssignedSession,
  type RunnerHarness
} from "./runner-agent-assignment.js"
import { usesAgentAccount } from "./runner-fork-assignment.js"

interface TokenRequest {
  readonly rejected?: string | undefined
}

export const runnerAgentAccess = async (
  env: CloudEnv,
  access: SessionAccess,
  input: TokenRequest
) => {
  const { services, assigned } = await openSession(env, access)
  const { harnessId, checkout, runnerStart, session } = assigned
  const binding = { harnessId, cwd: checkout.cwd, assignmentId: runnerStart.commandId }
  if (!usesAgentAccount(session)) return { kind: "root" as const, ...binding }

  const { accountId, token } = await agentToken(env, services, assigned, input)
  return {
    kind: "agent" as const,
    ...binding,
    worktreeOwnerId: checkout.worktreeOwnerId,
    accountId,
    authMethod: token.authMethod,
    accessToken: token.accessToken,
    ...(harnessId === "codex" && { organizationId: token.organizationId, planType: token.planType })
  }
}

export const claudeToken = async (env: CloudEnv, access: SessionAccess, input: TokenRequest) => {
  const { services, assigned } = await openSession(env, access)
  const isClaudeChild = assigned.harnessId === "claude-code" && assigned.session.createdByAgentId
  if (!isClaudeChild) throw new SandboxFailure(403, "No Claude sign-in for this chat")

  const { accountId, token } = await agentToken(env, services, assigned, input)
  return {
    accountId,
    cwd: assigned.checkout.cwd,
    authMethod: token.authMethod,
    accessToken: token.accessToken
  }
}

export const agentAccount = (
  services: SandboxServices,
  userId: string,
  harnessId: RunnerHarness,
  pinned?: string
) => runnerAccount(machineEnvironment(services.store, userId), harnessId, pinned)

export const missingAccount = (harnessId: RunnerHarness) =>
  new SandboxFailure(
    409,
    `Connect ${names[harnessId]} and sync its sign-in to use it in this sandbox.`
  )

const names = { "claude-code": "Claude Code", codex: "Codex" }

const openSession = async (env: CloudEnv, access: SessionAccess) => {
  const services = sandboxServices(env)
  await requireConsent(services, access.userId)
  const assigned = await env.DB.transaction((tx) => assignedSession(tx, access))
  assertOpenAgent(assigned.session)
  return { services, assigned }
}

const agentToken = async (
  env: CloudEnv,
  services: SandboxServices,
  { chat, session, harnessId }: AssignedSession,
  input: TokenRequest
) => {
  const accountId = session.harnessAccountId
  if (!accountId) throw missingAccount(harnessId)
  const account = await agentAccount(services, chat.userId, harnessId, accountId)
  if (!account) throw missingAccount(harnessId)

  const token = await issueSandboxToken(
    env,
    services,
    chat.userId,
    account.credential,
    input.rejected
  )
  if (token.harnessId !== harnessId)
    throw new SandboxFailure(403, `Reconnect ${names[harnessId]} in Codevisor`)
  return { accountId, token }
}
