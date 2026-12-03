import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import {
  makeAgentRuntime,
  makeDirectoryShellEnvCache,
  makeShellEnvCache,
  resolveShellEnv,
  type AgentRuntimeService
} from "@codevisor/agent-runtime"
import { makeLocalFiles } from "@codevisor/files"
import { makeGitHosts } from "@codevisor/git-hosts"
import { ownedProcesses } from "@codevisor/processes"
import { makeTerminalManager } from "@codevisor/terminal"
import { makeLocalCheckouts, useGitEnvironment } from "@codevisor/worktrees"
import { Effect } from "effect"

import type { RunnerTransport } from "./protocol.js"
import { agentProviderFactories } from "./providers.js"
import { reportFaults } from "./runner-faults.js"
import { serveRunner, type RunnerHost, type RunnerServices } from "./runner-host.js"
import { reapRunnerProcesses, reportOwnedProcesses } from "./runner-reaping.js"
import { makeTerminalPersistence } from "./terminal-persistence.js"

export const runRunnerProcess = async (
  transport: RunnerTransport,
  dataDir: string
): Promise<void> => {
  const stopReporting = reportOwnedProcesses(transport.send)
  const served = serveRunner(transport, (host) => machineServices(host, dataDir))
  reportFaults(served, (code) => process.exit(code))
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      served.services.saveTerminals()
      served.close()
    })
  }
  await served.closed
  served.services.saveTerminals()
  served.services.terminals.hangUp()
  await closeLoadedSessions(served.services.runtime)
  stopReporting()
  await reapRunnerProcesses(process.pid, ownedProcesses()).catch(() => undefined)
}

const sessionCloseLimitMs = 5_000

const machineServices = (host: RunnerHost, dataDir: string): RunnerServices => {
  const desktopResumed = host.desktopResumed()
  desktopResumed.catch(() => undefined)
  const terminals = makeTerminalManager({
    launchEnvironment: host.terminalEnvironment,
    restoreAfter: desktopResumed
  })
  const persistence = makeTerminalPersistence({
    dataDir,
    terminal: terminals,
    log: (line) => console.log(`[runner] ${line}`),
    onRestoreProgress: host.restoringTerminals
  })
  persistence.restore()
  persistence.startPeriodicFlush()
  persistence.flushOnResumeChange()
  const environment = machineEnvironment()
  useGitEnvironment(environment.shell.current)
  return {
    runtime: machineRuntime(host, environment),
    terminals,
    saveTerminals: persistence.finish,
    checkouts: makeLocalCheckouts({
      gitEnvironment: (directory) =>
        directory === undefined
          ? environment.shell.current()
          : environment.directory.current(directory),
      findPullRequest: makeGitHosts({ toolsDir: join(dataDir, "tools") }).github.findPullRequest
    }),
    files: makeLocalFiles({ previewCache: join(dataDir, "attachments") })
  }
}

interface MachineEnvironment {
  readonly shell: ReturnType<typeof makeShellEnvCache>
  readonly directory: ReturnType<typeof makeDirectoryShellEnvCache>
}

const machineEnvironment = (): MachineEnvironment => {
  const shell = makeShellEnvCache(() => resolveShellEnv())
  const directory = makeDirectoryShellEnvCache((cwd) => resolveShellEnv({ cwd }), {
    fallback: shell.current
  })
  return { shell, directory }
}

const machineRuntime = (
  host: RunnerHost,
  { shell: shellEnv, directory: directoryEnv }: MachineEnvironment
): AgentRuntimeService =>
  makeAgentRuntime({
    providerFactories: agentProviderFactories,
    resolveEnv: () => {
      directoryEnv.clear()
      return shellEnv.refresh()
    },
    resolveDirectoryEnv: directoryEnv.current,
    launchEnvironment: host.launchEnvironment
  })

const closeLoadedSessions = async (runtime: AgentRuntimeService): Promise<void> => {
  const closing = runtime
    .loadedAgentSessionIds()
    .map((sessionId) =>
      Effect.runPromise(runtime.closeAgentSession(sessionId)).catch(() => undefined)
    )
  await Promise.race([Promise.all(closing), sleep(sessionCloseLimitMs)])
}
