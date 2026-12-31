import { isDeepStrictEqual } from "node:util"

import { botDescendants } from "./bot-descendants.mjs"
import { projectBots, verifyBot } from "./bot-roster.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { timestamp, validId } from "./records.mjs"

const sessionKeys = [
  "id",
  "serverId",
  "projectId",
  "workspaceId",
  "createdAt",
  "cwd",
  "checkoutId",
  "worktreeName",
  "harnessId",
  "harnessAccountId",
  "origin",
  "createdBy",
  "createdByAgentId",
  "createdByAgentMachineId",
  "forkedFromAgentId",
  "forkedFromAgentMachineId"
]

function matches(row, source) {
  return sessionKeys.every((key) => row[key] === source[key])
}

function local(row, home = false) {
  if (!row || row.deletedAt != null || row.retiredAt != null || row.archivedAt != null) return false
  if (row.isArchived || row.isDetached || row.disabled || row.blocked || row.enabled === false)
    return false
  if (row.isSandbox || row.isRunner || row.sandboxId || row.runnerId) return false
  const { origin, isBot, ...fields } = row
  if (isBot && !(home && isBot === true)) return false
  if (origin != null && origin !== "codevisor") return false
  if (row.labels != null) {
    if (typeof row.labels !== "object" || Array.isArray(row.labels)) return false
    if (
      Object.keys(row.labels).some((key) =>
        /^codevisor-(?:sandbox|runner|restored-agent-session)(?:-|$)/i.test(key)
      )
    )
      return false
  }
  return publicSource(fields)
}

function exact(rows, id) {
  if (!Array.isArray(rows) || !validId(id)) return undefined
  const found = rows.filter((row) => row?.id?.toLowerCase?.() === id.toLowerCase())
  return found.length === 1 && found[0].id === id ? found[0] : undefined
}

export function agentRoute(owner, row, navigation) {
  const { session, chain, project } = row
  const identity = Object.fromEntries(sessionKeys.map((key) => [key, session[key]]))
  const checkout = exact(navigation.checkouts, session.checkoutId)
  const workspace = exact(navigation.workspaces, session.workspaceId)
  return {
    id: session.id,
    serverId: session.serverId,
    projectId: session.projectId,
    createdAt: session.createdAt,
    workspaceId: session.workspaceId,
    workspaceCreated: workspace?.createdAt,
    checkout: session.checkoutId,
    checkoutCreated: checkout?.createdAt,
    root: session.cwd,
    botAgent: { owner, chain, identity, projectCreated: project.createdAt }
  }
}

export function currentAgent(route, listing, homes) {
  const { owner } = route.botAgent
  const info = { id: owner.server, machineId: owner.machine, kind: "local" }
  const projects = homes ?? route.botAgent.chain.map((row) => row.host).filter(Boolean)
  const descendants = botDescendants(info, listing, owner, projects)
  const row = descendants.get(route.id)
  if (!row || !isDeepStrictEqual(route, agentRoute(owner, row, listing))) return undefined
  return { row, descendants }
}

export function agentDetail(route, session) {
  if (!session || !local(session) || session.isBot || session.latestBotMessage != null) return false
  return matches(session, route.botAgent.identity)
}

export function requireAgent(route, navigation, page, bots) {
  const { owner } = route.botAgent
  const info = { id: owner.server, machineId: owner.machine, kind: "local" }
  const roster = projectBots(info, navigation, bots).routes
  verifyBot(owner, roster.get(owner.id))
  const result = currentAgent(route, navigation, roster.values())
  if (!result || !agentDetail(route, result.row.session) || !agentDetail(route, page?.session))
    throw new Error("Bot agent changed")
  return result
}

export function agentMembership(route, navigation, validateCheckout) {
  const current = currentAgent(route, navigation)
  if (!current) return undefined
  const { project, session: summary } = current.row
  const { owner } = route.botAgent
  const host = route.botAgent.chain.at(-1).host
  const home = project.id === owner.project || project.id === host?.project
  if (!agentDetail(route, summary) || !local(project, home)) return undefined
  if (project.isBot && !home) return undefined
  if (project.serverId != null && project.serverId !== route.serverId) return undefined
  if (!timestamp(project.createdAt) || !validId(route.checkout)) return undefined
  const checkout = exact(navigation.checkouts, route.checkout)
  if (!local(checkout) || !validateCheckout(route, project, checkout, navigation.checkouts))
    return undefined
  const location = project.locations.find((row) => row.serverId === route.serverId)
  if (!local(location)) return undefined
  let workspace
  if (route.workspaceId != null) {
    workspace = exact(navigation.workspaces, route.workspaceId)
    if (
      !local(workspace, route.workspaceId === owner.workspace) ||
      workspace.serverId !== route.serverId ||
      workspace.projectId !== route.projectId
    )
      return undefined
    if (
      workspace.defaultCheckoutId === checkout.id &&
      workspace.rootDirectory != null &&
      workspace.rootDirectory !== route.root
    )
      return undefined
  }
  const links =
    navigation.panes?.filter(
      (row) =>
        row?.resourceKind === "session" &&
        row.resourceId?.toLowerCase?.() === route.id.toLowerCase()
    ) ?? []
  const [pane] = links
  if (
    pane &&
    (!workspace ||
      links.length !== 1 ||
      !local(pane) ||
      pane.workspaceId !== workspace.id ||
      pane.resourceId !== route.id ||
      pane.paneType !== "chat" ||
      pane.providerId !== "codevisor" ||
      (pane.resourceServerId != null && pane.resourceServerId !== route.serverId) ||
      (pane.checkoutId != null && pane.checkoutId !== route.checkout))
  )
    return undefined
  return { summary, project, location, workspace, checkout, pane }
}
