import { join } from "node:path"

import {
  connectRunner,
  forkRunner,
  runnerExited,
  type Runner,
  type RunnerFault,
  type RunnerOptions
} from "@codevisor/runner"

import { reportServerError } from "./infra/diagnostics/server-diagnostics.js"
import { processShutdown } from "./infra/shutdown-hooks.js"
import type { StartupReporter } from "./startup-progress.js"

export interface RunnerBoot {
  readonly dataDir: string
  readonly refreshLocalEnvironment: () => Promise<unknown>
  readonly desktopResumed: Promise<void>
  readonly withDesktop: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv
  readonly startup: StartupReporter
}

export interface BootedRunner extends Runner {
  readonly restored: () => Promise<void>
}

export const bootRunner = (boot: RunnerBoot): BootedRunner => {
  let restoring = true
  const runner = startRunner({
    dataDir: boot.dataDir,
    refreshLocalEnvironment: boot.refreshLocalEnvironment,
    launchEnvironment: (env) => boot.desktopResumed.then(() => boot.withDesktop(env)),
    terminalEnvironment: boot.withDesktop,
    desktopResumed: () => boot.desktopResumed,
    onTerminalsRestoring: (completed, total) => {
      if (!restoring) return
      boot.startup.work({ id: "terminals", name: "Restoring saved terminals", completed, total })
    }
  })
  processShutdown.add(runner.saveTerminals)
  return {
    ...runner,
    restored: async () => {
      await runner.started
      restoring = false
    }
  }
}

export type RunnerBootOptions = Pick<
  RunnerOptions,
  | "refreshLocalEnvironment"
  | "launchEnvironment"
  | "terminalEnvironment"
  | "desktopResumed"
  | "onTerminalsRestoring"
> & { readonly dataDir: string }

export const startRunner = ({ dataDir, ...options }: RunnerBootOptions): Runner =>
  connectRunner({
    ...options,
    connect: () => forkRunner({ dataDir, log }),
    lateEventsFolder: join(dataDir, "late-events"),
    exited: runnerExited,
    onFault: reportRunnerFault,
    log
  })

const log = (line: string): void => {
  console.error(`[runner] ${line}`)
}

const reportRunnerFault = (fault: RunnerFault): void => {
  const error = new Error(fault.message)
  if (fault.stack !== undefined) error.stack = fault.stack
  reportServerError(error, { component: "runner", tags: { origin: fault.origin } })
}
