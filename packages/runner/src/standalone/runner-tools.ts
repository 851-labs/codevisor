import {
  executionJobNotFound,
  executionJobWaitMs,
  inStartersMode,
  type AgentStarter,
  type MachineCallOrigin
} from "@codevisor/api"
import {
  budgetedCodevisorWait,
  makeCodeExecutor,
  shapedCodevisorAnswer,
  type CodeToolCall
} from "@codevisor/automation/code-execution"
import { jobFinishedMessage } from "@codevisor/chat-core/session-event-messages"
import {
  DESCRIBE_SKILL_PATH,
  DESCRIBE_SKILLS_PATH,
  executeToolDescription,
  SANDBOX_INSTRUCTION,
  FEED_CAPABILITY,
  feedEnabled,
  gatewayToolError,
  makeExecuteTool,
  makeExecutionJobs,
  makeFleet,
  pollJobInstructions,
  runningJobFields,
  SkillListing,
  SkillReading,
  skillsToolDescription,
  skillsToolResult,
  systemExecutionTimers,
  type ExecutionJobs,
  type ExecutionRun,
  type FeedGate,
  type Fleet,
  type FleetCloud,
  type GatewayToolsOptions,
  type SkillEntry,
  type SkillsArgs
} from "@codevisor/mcp/gateway-core"
import { z } from "zod"

import type { AgentOperations } from "./agent-tools.js"
import { callChild } from "./runner-children.js"
import { isRunnerPluginPath, type RunnerPlugins } from "./runner-plugins.js"
import { runnerGuides } from "./runner-skill-routes.js"
import type { RunnerSkills } from "./runner-skills.js"

export interface ToolHost {
  readonly onEvent?: ((id: string, messageId: string, text: string) => void) | undefined
  readonly plugins?: ((id: string) => RunnerPlugins) | undefined
  readonly savedSkills?: RunnerSkills | undefined
  readonly project?: { readonly id: string; readonly name: string } | undefined
  readonly machine: { readonly id: string; readonly name: string }
  readonly cloud: FleetCloud
  readonly feed?: FeedGate | undefined
  readonly starterOf?: ((chatId: string) => AgentStarter | undefined) | undefined
  readonly local?: (
    path: string,
    args: Record<string, unknown>,
    origin: MachineCallOrigin,
    signal: AbortSignal,
    plugins?: RunnerPlugins
  ) => Promise<unknown>
}

export const runnerTools = (host: ToolHost, dataDir: string) => {
  const fleet = makeFleet({
    cloud: host.cloud,
    now: Date.now,
    isSelf: (presence) => presence.deviceId === host.machine.id
  })
  const jobs = makeExecutionJobs({ dataDir, timers: systemExecutionTimers })
  jobs.subscribe(({ job, collected }) => {
    if (!collected())
      host.onEvent?.(job.sessionId, "job-" + job.jobId, jobFinishedMessage(job).text)
  })
  const execute = makeExecuteTool({ jobs, codeExecutor: makeCodeExecutor() })
  const forChat = async (
    sessionId: string,
    children: AgentOperations
  ): Promise<GatewayToolsOptions> => {
    const origin = { machineId: host.machine.id, machineName: host.machine.name, sessionId }
    const account = accountTools(fleet, origin)
    const hasFeed = await feedEnabled(host.feed)
    const entries = await runnerGuides(hasFeed)
    return {
      executeDescription: `${executeToolDescription(runnerInventory(hasFeed))}\n\n${SANDBOX_INSTRUCTION}`,
      execute: execute({
        sessionId,
        stillRunning: (job) =>
          JSON.stringify({ ...runningJobFields(job), next: pollJobInstructions(job.jobId) }),
        beginCall: (_args, execution) => {
          const plugins = host.plugins?.(sessionId)
          return {
            ...(plugins && { content: plugins.content }),
            invoker: {
              invoke: async (call) => {
                try {
                  return await dispatch(
                    { origin, host, fleet, children, account, jobs, execution, plugins },
                    call
                  )
                } catch (error) {
                  throw gatewayToolError(error)
                }
              }
            },
            context: { machine: host.machine },
            finish: async () => undefined
          }
        }
      }),
      skillsDescription: skillsToolDescription(entries),
      skills: async (args) => {
        const result = await readSkill(entries, args, account, host.savedSkills)
        return { content: [{ type: "text", text: result.text }], isError: result.isError }
      }
    }
  }
  return { forChat, forget: jobs.cancelSession }
}

const runnerInventory = (hasFeed: boolean): string =>
  [
    "- Codevisor: delegate work, manage agents and use paired machines.",
    ...(hasFeed ? [`- ${FEED_CAPABILITY}`] : []),
    "- Integrations and MCP servers: use plugins.search and machines.current.tools.search to find tools on your connected machines."
  ].join("\n")

const accountTools =
  (fleet: Fleet, origin: MachineCallOrigin) =>
  async (path: string, args: unknown, signal?: AbortSignal) => {
    const peer = fleet
      .peers()
      .filter((p) => p.presence.online && !p.presence.ephemeral)
      .toSorted((a, b) => a.id.localeCompare(b.id))[0]
    if (!peer)
      throw new Error("Connect a Codevisor machine to use its integrations and saved skills.")
    return fleet.invoke(peer, path, args, origin, signal)
  }

type AccountTools = ReturnType<typeof accountTools>

const readSkill = async (
  entries: ReadonlyArray<SkillEntry>,
  args: SkillsArgs,
  account: AccountTools,
  saved?: RunnerSkills
) => {
  if (args.name && entries.some((entry) => entry.name === args.name))
    return skillsToolResult(entries, args.name, args.file)
  if (saved) {
    entries = [...entries, ...(await saved())]
    return skillsToolResult(entries, args.name, args.file)
  }
  try {
    if (args.name) return SkillReading.parse(await account(DESCRIBE_SKILL_PATH, args))
    const { skills } = SkillListing.parse(await account(DESCRIBE_SKILLS_PATH, {}))
    const extra = skills.filter((s) => !entries.some((entry) => entry.name === s.name))
    const own = await skillsToolResult(entries, undefined)
    return { ...own, text: [own.text, ...extra.map((s) => s.name + " — " + s.summary)].join("\n") }
  } catch (error) {
    if (!args.name) return skillsToolResult(entries, undefined)
    return { isError: true, text: gatewayToolError(error).message }
  }
}

interface Caller {
  origin: MachineCallOrigin & { sessionId: string }
  host: ToolHost
  fleet: Fleet
  account: AccountTools
  children: AgentOperations
  jobs: ExecutionJobs
  plugins: RunnerPlugins | undefined
  execution: ExecutionRun
}

const requireService = (host: ToolHost) => {
  if (!host.local) throw new Error("Machine service unavailable")
  return host.local
}

const childCalls = new Set([
  "agents.start",
  "agents.list",
  "agents.wait",
  "agents.status",
  "agents.archive",
  "agents.message"
])

const dispatch = async (caller: Caller, { path, args, target }: CodeToolCall) => {
  const { fleet, origin, host, children, account, execution } = caller
  const { signal } = execution
  if (path.startsWith("fleet.")) throw new Error("Unknown tool")
  if (target?.machine) {
    const peer = fleet.byId(target.machine)
    if (!peer) throw new Error("Unknown machine: " + target.machine)
    const order = inStartersMode(path, args, host.starterOf?.(origin.sessionId))
    return fleet.invoke(peer, path, order, origin, signal)
  }
  const input = z.record(z.string(), z.unknown()).parse(args ?? {})
  const tool = path.replace(/^codevisor\./, "")
  if (path === "codevisor.machines.list") {
    const self = { ...host.machine, isCurrent: true, online: true, os: process.platform }
    return shapedCodevisorAnswer(tool, { machines: [self, ...fleet.summaries()] })
  }
  if (path.startsWith("codevisor.jobs.")) return job(caller, tool, input)
  if (path === "codevisor.agents.start" && input.sandbox !== undefined) {
    if (host.local) return host.local(path, input, origin, signal)
    return account(path, args, signal)
  }
  if (path.startsWith("codevisor.agents.")) {
    if (tool === "agents.subscriptions" || tool === "agents.unsubscribe")
      return requireService(host)(path, input, origin, signal)
    if (childCalls.has(tool)) return callChild(children, tool, input, execution, host.project)
    await children.call({ action: "status", agentId: z.uuid().parse(input.agentId) })
  }
  if (isRunnerPluginPath(path)) {
    if (host.local && caller.plugins) return host.local(path, input, origin, signal, caller.plugins)
    return account(path, args, signal)
  }
  if (path.startsWith("codevisor.")) {
    return requireService(host)(path, input, origin, signal, caller.plugins)
  }
  throw new Error("Choose a paired machine for " + path + " with machines.get().")
}

const job = async (
  { jobs, origin, execution }: Caller,
  tool: string,
  args: Record<string, unknown>
) => {
  const own = jobs.list(origin.sessionId)
  if (tool === "jobs.list") return shapedCodevisorAnswer(tool, { jobs: own })
  const id = z.string().parse(args.jobId)
  const found = own.find((item) => item.jobId === id)
  if (!found) throw new Error(executionJobNotFound(id))
  if (tool === "jobs.get") return found
  if (tool === "jobs.cancel") return jobs.cancel(id)
  if (tool !== "jobs.wait") throw new Error("Unknown job action")
  const { payload } = budgetedCodevisorWait(tool, args, execution.deadline())
  const { timeoutMs } = z.object({ timeoutMs: z.number().optional() }).parse(payload)
  return jobs.wait(id, executionJobWaitMs(timeoutMs), execution.signal)
}
