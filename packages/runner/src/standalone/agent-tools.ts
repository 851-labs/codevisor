import type { IncomingMessage, ServerResponse } from "node:http"
import { setTimeout as sleep } from "node:timers/promises"

import { HttpFailure, stringField } from "@codevisor/machine-routes"
import { registerGatewayTools, type GatewayToolsOptions } from "@codevisor/mcp/gateway-core"
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node"
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server"
import { z } from "zod"

type Call = (body: unknown) => Promise<unknown>

export interface AgentOperations {
  readonly call: Call
  readonly archive: (agentId: string) => Promise<unknown>
}

const result = async (work: () => Promise<unknown>): Promise<CallToolResult> => {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await work()) }] }
  } catch (error) {
    const text =
      error instanceof HttpFailure
        ? error.message
        : "Couldn't reach the agent. Check agents_list before retrying."
    return { isError: true, content: [{ type: "text", text }] }
  }
}

const wait = async (call: Call, agentId: string, timeout: number, signal: AbortSignal) => {
  const deadline = Date.now() + timeout * 1000
  for (;;) {
    const status = await call({ action: "status", agentId })
    if (stringField(status, "state") !== "working" || Date.now() >= deadline) return status
    await sleep(Math.min(2000, deadline - Date.now()), undefined, { signal })
  }
}

const agentId = z.uuid()
const prompt = z.string().trim().min(1).max(1_000_000)
const registerTools = (server: McpServer, { call, archive }: AgentOperations) => {
  server.registerTool(
    "agents_start",
    {
      description:
        "Start a Codex or Claude Code subagent (default Claude Code) in this sandbox. Share your current files including uncommitted edits, or request a separate Git worktree based on HEAD. Send a self-contained task. Use agents_wait to get the answer, then agents_archive when you no longer need the helper.",
      inputSchema: z.strictObject({
        title: z.string().trim().min(1).max(200),
        prompt,
        checkout: z.enum(["shared", "worktree"]).default("shared"),
        harness: z.enum(["codex", "claude-code"]).optional(),
        labels: z.record(z.string(), z.string()).optional(),
        model: z.string().trim().min(1).max(128).optional()
      })
    },
    (args) => result(() => call({ ...args, action: "start" }))
  )
  server.registerTool(
    "agents_list",
    {
      description: "List the unarchived subagents started by this chat, including after a restart.",
      inputSchema: z.strictObject({})
    },
    () => result(() => call({ action: "list" }))
  )
  server.registerTool(
    "agents_archive",
    {
      description:
        "Archive a subagent you started when you have its reply or its work is merged. This stops active work, clears queued messages and closes the tab. Shared files stay in place. Push work you need from a separate worktree first.",
      inputSchema: z.strictObject({ agentId })
    },
    (args) => result(() => archive(args.agentId))
  )
  server.registerTool(
    "agents_message",
    {
      description: "Send a follow-up task to one of your subagents.",
      inputSchema: z.strictObject({ agentId, prompt })
    },
    (args) => result(() => call({ ...args, action: "message" }))
  )
  server.registerTool(
    "agents_status",
    {
      description: "Read a subagent's state, pending question and latest reply.",
      inputSchema: z.strictObject({ agentId })
    },
    (args) => result(() => call({ ...args, action: "status" }))
  )
  server.registerTool(
    "agents_wait",
    {
      description:
        "Wait for a subagent's reply. If still working, wait again. Archive the agent with agents_archive when finished.",
      inputSchema: z.strictObject({ agentId, timeoutSeconds: z.int().min(1).max(300).default(60) })
    },
    (args, ctx) => result(() => wait(call, args.agentId, args.timeoutSeconds, ctx.mcpReq.signal))
  )
}

export const serveAgentTools = async (
  req: IncomingMessage,
  res: ServerResponse,
  operations: AgentOperations,
  gateway: GatewayToolsOptions
) => {
  const server = new McpServer({ name: "codevisor", version: "1" })
  registerTools(server, operations)
  registerGatewayTools(server, gateway)
  const transport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  })
  await server.connect(transport)
  res.once("close", () => void server.close())
  await transport.handleRequest(req, res)
}
