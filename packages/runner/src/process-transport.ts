import { fork, type ChildProcess } from "node:child_process"
import { fileURLToPath } from "node:url"

import { AgentRuntimeError } from "@codevisor/agent-runtime"
import type { ProcessIdentity } from "@codevisor/processes"

import type { RunnerTransport } from "./protocol.js"
import { pinRunnerFiles } from "./runner-files.js"
import { ownedProcessesIn, reapRunnerProcesses } from "./runner-reaping.js"

const runnerEntry = fileURLToPath(new URL("./main.js", import.meta.url))
const bootedRunner = pinRunnerFiles(runnerEntry)

const replacedByUpdate = (): AgentRuntimeError =>
  new AgentRuntimeError({
    operation: "connect",
    message:
      "Codevisor was updated while this server was running. Agents start again once it restarts."
  })

export interface ForkRunnerOptions {
  readonly dataDir: string
  readonly log: (line: string) => void
}

const RUNNER_EXIT_LIMIT_MS = 15_000

let previousRunner: Promise<void> = Promise.resolve()

export const forkRunner = ({ dataDir, log }: ForkRunnerOptions): RunnerTransport => {
  if (!bootedRunner.unchanged()) throw replacedByUpdate()

  const child = previousRunner.then(() =>
    fork(runnerEntry, ["--data-dir", dataDir], {
      detached: true,
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      serialization: "json",
      execArgv: process.execArgv.filter((argument) => !argument.startsWith("--inspect"))
    })
  )
  previousRunner = child.then(
    (forked) => superviseRunner(forked, log),
    () => undefined
  )
  return childTransport(child)
}

const superviseRunner = (child: ChildProcess, log: (line: string) => void): Promise<void> => {
  const pid = child.pid
  if (pid === undefined) return Promise.resolve()

  let owned: ReadonlyArray<ProcessIdentity> = []
  child.on("message", (message) => {
    owned = ownedProcessesIn(message) ?? owned
  })
  child.once("disconnect", () => {
    const limit = setTimeout(() => child.kill("SIGKILL"), RUNNER_EXIT_LIMIT_MS)
    limit.unref()
    child.once("exit", () => clearTimeout(limit))
  })
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      log(`The runner (pid ${String(pid)}) exited with ${signal ?? `code ${String(code)}`}`)
      reapRunnerProcesses(pid, owned)
        .catch((error: unknown) => {
          log(`Stopping the runner's processes failed: ${String(error)}`)
        })
        .finally(resolve)
    })
  })
}

export const parentTransport = (): RunnerTransport => ({
  send: (message) => {
    if (process.connected) process.send?.(message)
  },
  onMessage: (listener) => {
    process.on("message", listener)
  },
  onClose: (listener) => {
    process.once("disconnect", listener)
  },
  close: () => {
    if (process.connected) process.disconnect?.()
  }
})

const childTransport = (child: Promise<ChildProcess>): RunnerTransport => {
  const withChild = (use: (forked: ChildProcess) => void, failed?: () => void): void => {
    child.then(use, () => failed?.())
  }
  return {
    send: (message) => {
      withChild((forked) => {
        if (forked.connected) forked.send(message)
      })
    },
    onMessage: (listener) => {
      withChild((forked) => forked.on("message", listener))
    },
    onClose: (listener) => {
      let closed = false
      const once = () => {
        if (closed) return

        closed = true
        listener()
      }
      withChild((forked) => {
        forked.once("disconnect", once)
        forked.once("exit", once)
        forked.once("error", once)
      }, once)
    },
    close: () => {
      withChild((forked) => {
        if (forked.connected) forked.disconnect()
      })
    }
  }
}
