import {
  runnerBackgroundRequest,
  runnerWorkRequest,
  sandboxRemote,
  type SandboxRemote,
  type SandboxProvider
} from "@codevisor/sandboxes/core"

import type { StoredSandbox } from "./records.js"

export const CLOUD_ORIGIN = { machineId: "codevisor-cloud", machineName: "Codevisor Cloud" }

export interface SandboxReach extends SandboxRemote {
  readonly backgroundWork?: () => Promise<unknown>
  readonly savedWork?: (request: unknown) => Promise<void>
  readonly invoke: (tool: string, args: unknown) => Promise<unknown>
}

export const sandboxReach = (
  provider: SandboxProvider,
  machine: Pick<StoredSandbox, "providerMachineId" | "platform" | "runner">
): SandboxReach => {
  const remote = sandboxRemote(provider, machine)
  return {
    ...remote,
    ...(machine.runner
      ? {
          backgroundWork: async () => {
            if (!machine.providerMachineId) throw new Error("The sandbox isn't running")
            const { stdout } = await provider.exec(
              machine.providerMachineId,
              runnerBackgroundRequest
            )
            return stdout.trim() === "" ? undefined : (JSON.parse(stdout) as unknown)
          },
          savedWork: async (request: unknown) => {
            if (!machine.providerMachineId) throw new Error("The sandbox isn't running")
            const result = await provider.exec(
              machine.providerMachineId,
              runnerWorkRequest(request)
            )
            if (result.exitCode !== 0)
              throw new Error("The runner couldn't transfer the project's saved work")
          }
        }
      : {}),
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
