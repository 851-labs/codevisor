import { isDeepStrictEqual } from "node:util"

import { record } from "./capability-fields.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { available, off } from "./initial-chat.mjs"
import { workspaceLineage } from "./inspector-agents.mjs"
import { validId } from "./records.mjs"

const protectedLabel = /^codevisor-(?:sandbox|runner|bot|restored-agent-session)(?:-|$)/i

function accessible(row) {
  if (!available(row) || row.deletedAt != null || row.retiredAt != null) return false
  if (!off(row.isArchived) || row.archivedAt != null || !off(row.isDetached)) return false
  if (!off(row.isBot) || row.botId != null || row.latestBotMessage != null) return false
  if (!off(row.isRunner) || !off(row.isSandbox) || row.sandboxId != null) return false
  if (row.labels === undefined) return true
  if (!record(row.labels)) return false
  return Object.entries(row.labels).every(
    ([key, value]) => !protectedLabel.test(key) && typeof value === "string"
  )
}

function fromUser(row) {
  return (
    (row.createdBy === undefined || row.createdBy === "user") &&
    row.createdByAgentId == null &&
    row.createdByAgentMachineId == null
  )
}

export function ordinaryWorkspaceRecord(row) {
  return accessible(row) && fromUser(row)
}

function identity(row) {
  const { origin, ...fields } = row
  if (origin !== "codevisor" || !publicSource(fields) || !accessible(row)) return undefined
  if (!fromUser(row) && row.createdBy !== "agent") return undefined
  if (!validId(row.harnessId) || !validId(row.projectId)) return undefined
  return {
    id: row.id,
    serverId: row.serverId,
    projectId: row.projectId,
    workspaceId: row.workspaceId,
    checkoutId: row.checkoutId,
    cwd: row.cwd,
    worktreeName: row.worktreeName,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    createdByAgentId: row.createdByAgentId,
    createdByAgentMachineId: row.createdByAgentMachineId,
    forkedFromAgentId: row.forkedFromAgentId,
    forkedFromAgentMachineId: row.forkedFromAgentMachineId,
    harnessId: row.harnessId,
    harnessAccountId: row.harnessAccountId,
    agentSessionId: row.agentSessionId
  }
}

export function workspaceAgentDetail(route, session) {
  return (
    !!route.workspaceAgent &&
    !!session &&
    isDeepStrictEqual(route.workspaceAgent.identity, identity(session))
  )
}

export function withWorkspaceAgent(route, navigation, detail) {
  if (!route || route.botAgent || detail?.session?.createdBy !== "agent") return route
  try {
    const nodes = workspaceLineage(route, navigation)
    if (!nodes || nodes.length < 2) return route
    const chain = []
    for (const { session, tab } of nodes) {
      const who = identity(session)
      if (!who) return route
      chain.push({ ...who, tab })
    }
    const target = identity(detail.session)
    if (!target || !isDeepStrictEqual({ ...target, tab: nodes.at(-1).tab }, chain.at(-1)))
      return route
    const owner = { server: route.serverId, state: "active" }
    return { ...route, workspaceAgent: { owner, identity: target, chain } }
  } catch {
    return route
  }
}
