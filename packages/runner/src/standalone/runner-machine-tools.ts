import { remoteSessionKey, type Project } from "@codevisor/api"
import {
  makeCodevisorProvider,
  codevisorToolScopes,
  feedToolDefinitions
} from "@codevisor/automation/code-execution"
import { HttpFailure } from "@codevisor/machine-routes"
import {
  assertFeedAvailable,
  feedEnabled,
  searchGatewayCatalog,
  DESCRIBE_SKILLS_PATH,
  DESCRIBE_SKILL_PATH,
  describeSkills,
  describeSkill
} from "@codevisor/mcp/gateway-core"
import { sandboxSuccessfulToolResult } from "@codevisor/mcp/sandbox-results"
import type { CheckoutService } from "@codevisor/worktrees"
import { z } from "zod"

import type { ChatBindings } from "./chat-bindings.js"
import { childStart, waitForAgents } from "./runner-children.js"
import { agentBranchDiff, readAgentItem, searchAgentTranscript } from "./runner-debug.js"
import { invokeAgent } from "./runner-gateway.js"
import { isRunnerPluginPath } from "./runner-plugins.js"
import type { RunnerShell } from "./runner-shell.js"
import { runnerGuides } from "./runner-skill-routes.js"
import type { ToolHost } from "./runner-tools.js"
import type { sessionRequest } from "./session-routes.js"

const childEvents = new Set([
  "agents.detach",
  "agents.subscribe",
  "agents.subscriptions",
  "agents.unsubscribe"
])
const agentTools = new Set([
  "agents.list",
  "agents.status",
  "agents.wait",
  "agents.archive",
  "agents.message",
  "agents.answer",
  "agents.cancel",
  "agents.debug.state",
  "agents.debug.search",
  "agents.debug.item",
  "agents.debug.branch_diff",
  "agents.debug.transcript",
  "agents.debug.queue",
  "agents.debug.queue_update",
  "agents.debug.queue_reorder",
  "agents.debug.queue_delete",
  "agents.debug.queue_send_now"
])

interface Options {
  readonly plugins: NonNullable<ToolHost["plugins"]>
  readonly savedSkills: NonNullable<ToolHost["savedSkills"]>
  readonly feed: ToolHost["feed"]
  readonly baseUrl: () => string
  readonly shell: RunnerShell
  readonly bindings: ChatBindings
  readonly checkouts: CheckoutService
  readonly project: Project
  readonly request: ReturnType<typeof sessionRequest>
  readonly machine: ToolHost["machine"]
}

export type MachineTool = NonNullable<ToolHost["local"]>
const context = z.object({
  session: z.object({
    workspaceId: z.string().optional(),
    worktreeName: z.string().optional(),
    createdByAgentId: z.string().optional(),
    createdByAgentMachineId: z.string().optional()
  })
})

export const runnerMachineTools = ({
  baseUrl,
  project,
  request,
  machine,
  shell,
  bindings,
  checkouts,
  plugins,
  savedSkills,
  feed
}: Options) => {
  const provider = makeCodevisorProvider(baseUrl, async () => "", {
    agentApi: ({ sessionId, signal }, name) => {
      if (!name.startsWith("events.")) return undefined
      const action = name.slice("events.".length)
      return async (_method, path, options) => {
        const url = new URL(path, "http://127.0.0.1")
        const body = z.record(z.string(), z.unknown()).parse(options?.body ?? {})
        const id = decodeURIComponent(url.pathname.split("/").at(-1)!)
        if (action === "get") body.eventId = id
        if (action === "unsubscribe") body.subscriptionId = id
        if (action === "topics" && url.searchParams.has("query"))
          body.query = url.searchParams.get("query")
        return request(sessionId, "plugin-events", "", { ...body, action }, signal)
      }
    },
    currentContext: async ({ sessionId }) => {
      const { session } = context.parse(await request(sessionId, "detail", "?limit=1"))
      const { workspaceId, worktreeName, createdByAgentId, createdByAgentMachineId } = session
      return {
        machine,
        ...(workspaceId && { workspaceId }),
        ...(worktreeName && { worktreeName }),
        ...(createdByAgentId && { createdByAgentId }),
        ...(createdByAgentMachineId && { createdByAgentMachineId })
      }
    }
  })
  const server = { id: provider.id, name: "Codevisor" }
  const names = new Set([...provider.tools, ...feedToolDefinitions].map((tool) => tool.name))
  const scopes = codevisorToolScopes([...names])
  const toolsFor = (hasFeed: boolean) =>
    [...provider.tools, ...(hasFeed ? feedToolDefinitions : [])].map((tool) => ({ server, tool }))
  const skillsFor = async (hasFeed: boolean) => [
    ...(await runnerGuides(hasFeed)),
    ...(await savedSkills())
  ]
  const mainId = async () => {
    const sessions = z
      .array(
        z.object({
          id: z.uuid(),
          workspace: z.unknown().optional(),
          createdByAgentId: z.string().optional(),
          isArchived: z.boolean().optional()
        })
      )
      .parse(await request(project.id, "navigation", ""))
    const main =
      sessions.find((session) => session.workspace && !session.isArchived) ??
      sessions.find((session) => !session.createdByAgentId && !session.isArchived)
    if (!main) throw new HttpFailure(404, "No active chat for this workspace")
    return main.id
  }
  const invoke: MachineTool = async (path, args, origin, signal, callerPlugins) => {
    const local = origin.machineId === machine.id
    const offersFeed = async () => local && (await feedEnabled(feed))
    if (path === DESCRIBE_SKILLS_PATH) return describeSkills(await skillsFor(await offersFeed()))
    if (path === DESCRIBE_SKILL_PATH)
      return describeSkill(await skillsFor(await offersFeed()), args)
    if (path === "codevisor.agents.start" && args.sandbox === undefined) {
      return request(await mainId(), "agents", "", { ...childStart.parse(args), action: "start" })
    }
    if (path === "codevisor.agents.wait")
      return waitForAgents((id) => request(id, "agent", ""), args, signal)
    if (path.startsWith("codevisor.shell.")) return shell.invoke(path, args, origin, signal)
    if (path.startsWith("codevisor.agents.debug.")) {
      const id = z.uuid().parse(args.agentId)
      if (path.endsWith(".search")) return searchAgentTranscript(request, id, args, signal)
      if (path.endsWith(".item")) return readAgentItem(request, id, args, signal)
      if (path.endsWith(".branch_diff")) return agentBranchDiff(request, id, bindings, checkouts)
    }
    if (path === "describe.tool") {
      const target = z
        .string()
        .parse(args.path)
        .replace(/^codevisor\./, "")
      const match = toolsFor(await offersFeed()).find(({ tool }) => tool.name === target)
      if (match) return match.tool
    }
    if (isRunnerPluginPath(path)) {
      const catalog = callerPlugins ?? plugins(await mainId())
      if (path !== "search") return catalog.invoke(path, args, signal)
      const { query, limit } = z
        .object({ query: z.string().default(""), limit: z.number().default(12) })
        .parse(args)
      const hasFeed = await offersFeed()
      const [external, skills] = await Promise.all([catalog.tools(signal), skillsFor(hasFeed)])
      return searchGatewayCatalog(
        query,
        limit,
        new Set(["codevisor"]),
        [...toolsFor(hasFeed), ...external],
        skills
      )
    }
    const name = path.replace(/^codevisor\./, "")
    if (agentTools.has(name)) return invokeAgent(project, request, { path, args, origin })
    if (!names.has(name)) throw new HttpFailure(404, "Unknown machine operation")
    if (!local && scopes[name] === "chat")
      throw new HttpFailure(403, "This operation requires a local chat")
    if (name.startsWith("feed.")) await assertFeedAvailable(feed, local)
    const sessionId = local
      ? (origin.sessionId ?? "")
      : remoteSessionKey(origin.machineId, origin.sessionId)
    if (childEvents.has(name)) {
      if (!local || !origin.sessionId)
        throw new HttpFailure(403, "This operation requires the parent chat")
      return request(
        sessionId,
        "child-events",
        "",
        { ...args, action: name.slice("agents.".length) },
        signal
      )
    }
    const result = await provider.invoke({ sessionId, projectId: project.id, signal }, name, args)
    const collector = callerPlugins?.artifacts ?? {
      content: [],
      maxItems: 4,
      maxBytes: 10 * 1024 * 1024
    }
    return sandboxSuccessfulToolResult(result, collector, path)
  }
  return { invoke }
}

export type RunnerMachineTools = ReturnType<typeof runnerMachineTools>
