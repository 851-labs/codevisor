import { CODEVISOR_API_TOOLS } from "./codevisor-api-tools.js"
import { shapedToolResult } from "./codevisor-tool-shapes.js"
import { budgetedWaitPayload, type BudgetedPayload } from "./codevisor-wait-budget.js"

const specOf = (tool: string) => {
  const spec = CODEVISOR_API_TOOLS.find((candidate) => candidate.name === tool)
  if (spec === undefined) throw new Error(`${tool} is not a Codevisor API tool`)
  return spec
}

export const shapedCodevisorAnswer = (tool: string, body: unknown): unknown =>
  shapedToolResult(specOf(tool), body)

export const budgetedCodevisorWait = (
  tool: string,
  payload: unknown,
  deadline: number | undefined,
  now?: () => number
): BudgetedPayload => budgetedWaitPayload(specOf(tool), payload, { sessionId: "", deadline }, now)
