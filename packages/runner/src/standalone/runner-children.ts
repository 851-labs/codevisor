import { setTimeout as sleep } from "node:timers/promises"

import { AgentSummary, CHOSEN_MODE, chosenMode, modeForStartedAgent } from "@codevisor/api"
import { type ExecutionRun } from "@codevisor/mcp/gateway-core"
import { Schema } from "effect"
import { z } from "zod"

import type { AgentOperations } from "./agent-tools.js"
import { listAgents } from "./runner-gateway.js"

const childHarness = z.enum(["codex", "claude-code"])

export const childStart = z.object({
  title: z.string().min(1),
  prompt: z.string().min(1),
  harness: childHarness.optional(),
  checkout: z.enum(["shared", "worktree"]).default("shared"),
  model: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional()
})

export const orderedStart = (args: Record<string, unknown>) => ({
  ...childStart.parse(args),
  ...startersLimit(args)
})

const startersLimit = ({ harness, callerDefaults }: Record<string, unknown>) => {
  const defaults = starterDefaults.safeParse(callerDefaults)
  const mode = chosenMode(defaults.data?.configSelections)
  if (mode === undefined) return {}
  if (harness !== undefined) return { mode }

  const own = childHarness.safeParse(defaults.data?.harness)
  if (own.success) return { harness: own.data, mode }
  return { mode: modeForStartedAgent({ [CHOSEN_MODE]: mode }, undefined, false) }
}

const starterDefaults = z.object({
  harness: z.string().optional(),
  configSelections: z.record(z.string(), z.string()).optional()
})

export const callChild = async (
  children: AgentOperations,
  tool: string,
  args: Record<string, unknown>,
  execution: ExecutionRun,
  project?: { id: string; name: string }
) => {
  if (tool === "agents.start") return children.call({ ...childStart.parse(args), action: "start" })
  if (tool === "agents.list") {
    const childrenList = await children.call({ action: "list" })
    if (!project) return { items: childrenList }
    return listAgents(
      project,
      Schema.decodeUnknownSync(Schema.Array(AgentSummary))(childrenList),
      args
    )
  }
  if (tool === "agents.wait")
    return waitForAgents(
      (id) => children.call({ action: "status", agentId: id }),
      args,
      execution.signal,
      execution.deadline()
    )
  const agentId = z.uuid().parse(args.agentId)
  switch (tool) {
    case "agents.status":
      return children.call({ action: "status", agentId })
    case "agents.archive":
      return children.archive(agentId)
    case "agents.message":
      return children.call({
        action: "message",
        agentId,
        prompt: z.string().min(1).parse(args.text)
      })
    default:
      throw new Error("Unsupported child operation: " + tool)
  }
}

const status = z.object({ state: z.string() }).passthrough()
export const waitForAgents = async (
  read: (id: string) => Promise<unknown>,
  args: Record<string, unknown>,
  signal: AbortSignal,
  limit?: number
) => {
  const { agentIds, until, timeoutMs } = z
    .object({
      agentIds: z.array(z.uuid()).min(1).max(100),
      until: z.array(z.string()).default(["idle", "errored", "waitingForUser"]),
      timeoutMs: z.number().min(0).max(300000).default(60000)
    })
    .parse(args)
  const deadline = Math.min(limit ?? Infinity, Date.now() + timeoutMs)
  for (;;) {
    const items = await Promise.all(
      agentIds.map(async (agentId) => status.parse(await read(agentId)))
    )
    if (items.some((item) => until.includes(item.state))) return { items, timedOut: false }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return { items, timedOut: true }
    await sleep(Math.min(remaining, 2000), undefined, { signal })
  }
}
