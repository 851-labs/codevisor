import { channel as diagnosticsChannel } from "node:diagnostics_channel"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import {
  makeAgentRuntime,
  makeDirectoryShellEnvCache,
  makeShellEnvCache,
  resolveShellEnv,
  type AgentRuntimeService,
  type ProviderFactory
} from "@codevisor/agent-runtime"
import { makeLocalFiles } from "@codevisor/files"
import { makeGitHosts } from "@codevisor/git-hosts"
import { ownedProcesses } from "@codevisor/processes"
import { makeTerminalManager } from "@codevisor/terminal"
import { makeLocalCheckouts, useGitEnvironment } from "@codevisor/worktrees"
import { Effect } from "effect"

import { openEventJournal } from "./event-journal.js"
import type { RunnerTransport } from "./protocol.js"
import { agentProviderFactories } from "./providers.js"
import { acceptChannels } from "./resumable-channel.js"
import { makeEventDelivery } from "./runner-events.js"
import { reportFaults } from "./runner-faults.js"
import { hostRunner, type RunnerHost, type RunnerServices } from "./runner-host.js"
import { reapRunnerProcesses, reportOwnedProcesses } from "./runner-reaping.js"
import { makeTerminalPersistence } from "./terminal-persistence.js"

export const runRunnerProcess = async (
  transport: RunnerTransport,
  dataDir: string
): Promise<void> => {
  const stopReporting = reportOwnedProcesses(transport.send)
  const journal = openEventJournal(join(dataDir, "runner-events"))
  const runner = hostRunner((host) => machineServices(host, dataDir), makeEventDelivery(journal))
  const ended = Promise.withResolvers<void>()
  const channels = acceptChannels((channel) => {
    channel.onClose(ended.resolve)
    runner.serve(channel)
  })
  const stop = (): void => {
    channels.end()
    ended.resolve()
  }
  channels.accept(transport)
  transport.onClose(stop)
  reportFaults(runner, (code) => process.exit(code))
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      runner.services()?.saveTerminals()
      stop()
    })
  }
  await ended.promise
  const services = runner.services()
  services?.saveTerminals()
  services?.terminals.hangUp()
  if (services !== undefined) await closeLoadedSessions(services.runtime)
  await Promise.race([journal.saved(), sleep(sessionCloseLimitMs)])
  journal.close()
  stopReporting()
  await reapRunnerProcesses(process.pid, ownedProcesses()).catch(() => undefined)
}

const sessionCloseLimitMs = 5_000

export const machineServices = (
  host: RunnerHost,
  dataDir: string,
  providerFactories: ReadonlyArray<ProviderFactory> = agentProviderFactories(dataDir)
): RunnerServices => {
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
    runtime: machineRuntime(host, environment, providerFactories),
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

const sessionActivity = diagnosticsChannel("codevisor.harness-kit.activity")

const machineRuntime = (
  host: RunnerHost,
  { shell: shellEnv, directory: directoryEnv }: MachineEnvironment,
  providerFactories: ReadonlyArray<ProviderFactory>
): AgentRuntimeService =>
  makeAgentRuntime({
    providerFactories,
    ...(sessionActivity.hasSubscribers && {
      onSessionActivity: (activity, key) => sessionActivity.publish({ activity, agent: key.agent })
    }),
    resolveEnv: () => {
      directoryEnv.clear()
      return shellEnv.refresh()
    },
    resolveDirectoryEnv: directoryEnv.current,
    launchEnvironment: host.launchEnvironment
  })

const closeLoadedSessions = async (runtime: AgentRuntimeService): Promise<void> => {
  if (runtime.closeAllSessions) {
    await Promise.race([runtime.closeAllSessions(), sleep(sessionCloseLimitMs)])
    return
  }
  const closing = runtime
    .loadedAgentSessionIds()
    .map((sessionId) =>
      Effect.runPromise(runtime.closeAgentSession(sessionId)).catch(() => undefined)
    )
  await Promise.race([Promise.all(closing), sleep(sessionCloseLimitMs)])
}
