import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server"
import type { CallToolResult } from "@modelcontextprotocol/server"
import { z } from "zod"

import type { ExecuteArgs, ExecuteRequestContext } from "./gateway-execute-core.js"
import { EXECUTE_DEFAULT_TIMEOUT_MS, EXECUTE_MAX_TIMEOUT_MS } from "./mcp-gateway-execution.js"
import { DESCRIPTION_GUIDANCE } from "./mcp-gateway-skills.js"

export interface SkillsArgs {
  readonly name?: string | undefined
  readonly file?: string | undefined
}

export interface GatewayToolsOptions {
  readonly executeDescription: string
  readonly execute: (args: ExecuteArgs, ctx: ExecuteRequestContext) => Promise<CallToolResult>
  readonly skillsDescription: string
  readonly skills: (args: SkillsArgs) => Promise<CallToolResult>
}

export interface GatewayTools {
  readonly executeTool: RegisteredTool
  readonly skillsTool: RegisteredTool
}

const executeInput = z.object({
  description: z.string().min(1).describe(DESCRIPTION_GUIDANCE),
  code: z.string().min(1),
  timeout_ms: z
    .number()
    .int()
    .min(1_000)
    .max(EXECUTE_MAX_TIMEOUT_MS)
    .optional()
    .describe(
      `How long to wait for the result, in milliseconds; default ${EXECUTE_DEFAULT_TIMEOUT_MS}. Work still running then keeps going in the background and the call returns a job handle instead of failing.`
    )
})

const skillsInput = z.object({
  name: z
    .string()
    .optional()
    .describe(
      'A skill name from this tool\'s description, e.g. "execute". Omit to list every skill.'
    ),
  file: z
    .string()
    .optional()
    .describe(
      "A supporting file of a plugin skill, by the path its instructions list, e.g. references/checklist.md. Needs name."
    )
})

export const registerGatewayTools = (
  server: McpServer,
  options: GatewayToolsOptions
): GatewayTools => ({
  executeTool: server.registerTool(
    "execute",
    { description: options.executeDescription, inputSchema: executeInput },
    options.execute
  ),
  skillsTool: server.registerTool(
    "skills",
    {
      description: options.skillsDescription,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      inputSchema: skillsInput
    },
    options.skills
  )
})
