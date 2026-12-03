import { setTimeout as sleep } from "node:timers/promises"

import {
  makeAgentRuntime,
  makeDirectoryShellEnvCache,
  makeShellEnvCache,
  resolveShellEnv,
  type AgentRuntimeService
} from "@codevisor/agent-runtime"
import { Effect } from "effect"

import type { RunnerTransport } from "./protocol.js"
import { agentProviderFactories } from "./providers.js"
import { reportFaults } from "./runner-faults.js"
import { serveRunner, type RunnerHost } from "./runner-host.js"

export const runRunnerProcess = async (transport: RunnerTransport): Promise<void> => {
  const served = serveRunner(transport, machineRuntime)
  reportFaults(served, (code) => process.exit(code))
  await served.closed
  await closeLoadedSessions(served.runtime)
}

const sessionCloseLimitMs = 5_000

const machineRuntime = (host: RunnerHost): AgentRuntimeService => {
  const shellEnv = makeShellEnvCache(() => resolveShellEnv())
  const directoryEnv = makeDirectoryShellEnvCache((cwd) => resolveShellEnv({ cwd }), {
    fallback: shellEnv.current
  })
  return makeAgentRuntime({
    providerFactories: agentProviderFactories,
    resolveEnv: () => {
      directoryEnv.clear()
      return shellEnv.refresh()
    },
    resolveDirectoryEnv: directoryEnv.current,
    launchEnvironment: host.launchEnvironment
  })
}

const closeLoadedSessions = async (runtime: AgentRuntimeService): Promise<void> => {
  const closing = runtime
    .loadedAgentSessionIds()
    .map((sessionId) =>
      Effect.runPromise(runtime.closeAgentSession(sessionId)).catch(() => undefined)
    )
  await Promise.race([Promise.all(closing), sleep(sessionCloseLimitMs)])
}
