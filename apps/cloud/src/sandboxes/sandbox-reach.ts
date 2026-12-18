import type { Sandbox } from "@codevisor/api"
import { sandboxRemote, type SandboxRemote, type SandboxProvider } from "@codevisor/sandboxes/core"

export const CLOUD_ORIGIN = { machineId: "codevisor-cloud", machineName: "Codevisor Cloud" }

export interface SandboxReach extends SandboxRemote {
  readonly invoke: (tool: string, args: unknown) => Promise<unknown>
}

export const sandboxReach = (
  provider: SandboxProvider,
  machine: Pick<Sandbox, "providerMachineId" | "platform">
): SandboxReach => {
  const remote = sandboxRemote(provider, machine)
  return {
    ...remote,
    invoke: async (tool, args) => {
      const answer = await remote.request("POST", "/v1/gateway/invoke", {
        path: tool,
        args,
        origin: CLOUD_ORIGIN
      })
      return toolResult(answer)
    }
  }
}

const toolResult = (answer: unknown): unknown => {
  const result = field(answer, "result")
  const content = field(result, "content")
  const first: unknown = Array.isArray(content) ? content[0] : undefined
  const text = field(first, "text")
  if (typeof text !== "string") return result
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

export const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
