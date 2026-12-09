import { CodeExecutionToolError } from "@codevisor/automation/code-execution"

import { isRecord } from "./mcp-guards.js"
import { errorMessage } from "./mcp-support.js"

export const gatewayToolError = (cause: unknown): CodeExecutionToolError => {
  if (cause instanceof CodeExecutionToolError) return cause
  const { code, details }: Record<string, unknown> = isRecord(cause) ? cause : {}
  return new CodeExecutionToolError(errorMessage(cause), {
    ...(typeof code === "string" ? { code } : {}),
    ...(isRecord(details) ? { details } : {})
  })
}
