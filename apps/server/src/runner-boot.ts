import {
  forkRunner,
  makeRunnerRuntime,
  type RunnerFault,
  type RunnerRuntime
} from "@codevisor/runner"

import { reportServerError } from "./infra/diagnostics/server-diagnostics.js"

export interface RunnerBootOptions {
  readonly refreshLocalEnvironment: () => Promise<unknown>
  readonly launchEnvironment: (env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv>
}

export const startRunner = (options: RunnerBootOptions): RunnerRuntime =>
  makeRunnerRuntime({
    connect: () => forkRunner(log),
    refreshLocalEnvironment: options.refreshLocalEnvironment,
    launchEnvironment: options.launchEnvironment,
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
