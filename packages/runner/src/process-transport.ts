import { spawn, type ChildProcess } from "node:child_process"
import { Socket } from "node:net"
import { fileURLToPath } from "node:url"

import { AgentRuntimeError } from "@codevisor/agent-runtime"
import type { ProcessIdentity } from "@codevisor/processes"

import { ensureNotInheritable } from "./connection-inheritance.js"
import type { RunnerTransport } from "./protocol.js"
import { pinRunnerFiles } from "./runner-files.js"
import { ownedProcessesIn, reapRunnerProcesses } from "./runner-reaping.js"
import { framedTransport } from "./wire-frames.js"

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
const RUNNER_CONNECTION_FD = 3

let previousRunner: Promise<void> = Promise.resolve()

export const forkRunner = ({ dataDir, log }: ForkRunnerOptions): RunnerTransport => {
  if (!bootedRunner.unchanged()) throw replacedByUpdate()

  const connection = previousRunner.then(() => spawnRunner(dataDir))
  previousRunner = connection.then(
    (connected) => superviseRunner(connected, log),
    () => undefined
  )
  return pendingTransport(connection)
}

export const runnerExited = (): Promise<void> => previousRunner

interface RunnerConnection {
  readonly child: ChildProcess
  readonly transport: RunnerTransport
}

const spawnRunner = (dataDir: string): RunnerConnection => {
  const child = spawn(
    process.execPath,
    [
      ...process.execArgv.filter((argument) => !argument.startsWith("--inspect")),
      runnerEntry,
      "--data-dir",
      dataDir
    ],
    {
      detached: true,
      windowsHide: true,
      stdio: ["ignore", "inherit", "inherit", process.platform === "win32" ? "overlapped" : "pipe"]
    }
  )
  const pipe = child.stdio[3]
  if (!(pipe instanceof Socket)) {
    child.kill("SIGKILL")
    throw new Error("The runner started without its connection")
  }
  return { child, transport: closedWithChild(framedTransport(pipe), child) }
}

const closedWithChild = (transport: RunnerTransport, child: ChildProcess): RunnerTransport => ({
  ...transport,
  onClose: (listener) => {
    let closed = false
    const once = () => {
      if (closed) return

      closed = true
      listener()
    }
    transport.onClose(once)
    child.once("exit", once)
    child.once("error", once)
  }
})

const superviseRunner = (
  { child, transport }: RunnerConnection,
  log: (line: string) => void
): Promise<void> => {
  const pid = child.pid
  if (pid === undefined) return Promise.resolve()

  let owned: ReadonlyArray<ProcessIdentity> = []
  transport.onMessage((message) => {
    owned = ownedProcessesIn(message) ?? owned
  })
  transport.onClose(() => {
    if (child.exitCode !== null || child.signalCode !== null) return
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

export const parentTransport = (): RunnerTransport => {
  ensureNotInheritable(RUNNER_CONNECTION_FD)
  return framedTransport(new Socket({ fd: RUNNER_CONNECTION_FD, readable: true, writable: true }))
}

const pendingTransport = (connection: Promise<RunnerConnection>): RunnerTransport => {
  const withTransport = (use: (transport: RunnerTransport) => void, failed?: () => void): void => {
    connection.then(
      ({ transport }) => use(transport),
      () => failed?.()
    )
  }
  return {
    send: (message) => {
      withTransport((transport) => transport.send(message))
    },
    onMessage: (listener) => {
      withTransport((transport) => transport.onMessage(listener))
    },
    onClose: (listener) => {
      withTransport((transport) => transport.onClose(listener), listener)
    },
    close: () => {
      withTransport((transport) => transport.close())
    }
  }
}
