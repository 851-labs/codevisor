import type { Project } from "@codevisor/api"
import { makeCodevisorProvider } from "@codevisor/automation/code-execution"
import { HttpFailure } from "@codevisor/machine-routes"
import {
  searchGatewayCatalog,
  DESCRIBE_SKILLS_PATH,
  DESCRIBE_SKILL_PATH,
  describeSkills,
  describeSkill
} from "@codevisor/mcp/gateway-core"
import type { CheckoutService } from "@codevisor/worktrees"
import { z } from "zod"

import type { ChatBindings } from "./chat-bindings.js"
import { childStart, waitForAgents } from "./runner-children.js"
import { agentBranchDiff, readAgentItem, searchAgentTranscript } from "./runner-debug.js"
import { invokeAgent } from "./runner-gateway.js"
import { isRunnerPluginPath, runnerPluginTools } from "./runner-plugins.js"
import type { RunnerShell } from "./runner-shell.js"
import { runnerGuides } from "./runner-skill-routes.js"
import type { ToolHost } from "./runner-tools.js"
import type { sessionRequest } from "./session-routes.js"

const apiTools = new Set([
  "server.info",
  "server.health",
  "projects.list",
  "harnesses.list",
  "files.read",
  "workspaces.list",
  "workspaces.panes_list",
  "context.current",
  "agents.debug.update",
  "agents.debug.config_set",
  "agents.debug.mode_set",
  "agents.debug.goal_set",
  "agents.debug.goal_clear",
  "agents.debug.usage_limits"
])
const agentTools = new Set([
  "agents.start",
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
  savedSkills
}: Options) => {
  const provider = makeCodevisorProvider(baseUrl, async () => "", {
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
  const supported = new Set([
    ...apiTools,
    ...agentTools,
    ...runnerPluginTools,
    "shell.exec",
    "shell.task_get",
    "shell.task_stop",
    "shell.activity",
    "machines.list",
    "jobs.list",
    "jobs.get",
    "jobs.wait",
    "jobs.cancel"
  ])
  const tools = provider.tools
    .filter(({ name }) => supported.has(name))
    .map((tool) => ({ server, tool }))
  const guides = runnerGuides()
  const entries = async () => [...(await guides), ...(await savedSkills())]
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
    if (path === DESCRIBE_SKILLS_PATH) return describeSkills(await entries())
    if (path === DESCRIBE_SKILL_PATH) return describeSkill(await entries(), args)
    if (path === "codevisor.agents.start") {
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
      const match = tools.find(({ tool }) => tool.name === target)
      if (match) return match.tool
    }
    if (isRunnerPluginPath(path)) {
      const catalog = callerPlugins ?? plugins(await mainId())
      if (path !== "search") return catalog.invoke(path, args, signal)
      const { query, limit } = z
        .object({ query: z.string().default(""), limit: z.number().default(12) })
        .parse(args)
      const [external, skills] = await Promise.all([catalog.tools(signal), entries()])
      return searchGatewayCatalog(
        query,
        limit,
        new Set(["codevisor"]),
        [...tools, ...external],
        skills
      )
    }
    const name = path.replace(/^codevisor\./, "")
    if (agentTools.has(name)) return invokeAgent(project, request, { path, args, origin })
    if (!apiTools.has(name)) throw new HttpFailure(404, "Unknown machine operation")
    const sessionId = origin.sessionId ?? ""
    const result = await provider.invoke({ sessionId, projectId: project.id, signal }, name, args)
    const first = result.content[0]
    if (first?.type !== "text") throw new HttpFailure(502, "Unexpected machine answer")
    if (result.isError) throw new HttpFailure(400, first.text)
    return first.text ? JSON.parse(first.text) : null
  }
  return { invoke }
}

export type RunnerMachineTools = ReturnType<typeof runnerMachineTools>
