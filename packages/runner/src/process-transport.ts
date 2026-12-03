import { fork, type ChildProcess } from "node:child_process"
import { fileURLToPath } from "node:url"

import { AgentRuntimeError } from "@codevisor/agent-runtime"

import type { RunnerTransport } from "./protocol.js"
import { pinRunnerFiles } from "./runner-files.js"

const runnerEntry = fileURLToPath(new URL("./main.js", import.meta.url))
const bootedRunner = pinRunnerFiles(runnerEntry)

const replacedByUpdate = (): AgentRuntimeError =>
  new AgentRuntimeError({
    operation: "connect",
    message:
      "Codevisor was updated while this server was running. Agents start again once it restarts."
  })

export const forkRunner = (log: (line: string) => void): RunnerTransport => {
  if (!bootedRunner.unchanged()) throw replacedByUpdate()

  const child = fork(runnerEntry, [], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    serialization: "json",
    execArgv: process.execArgv.filter((argument) => !argument.startsWith("--inspect"))
  })
  child.once("exit", (code, signal) => {
    log(`The runner (pid ${String(child.pid)}) exited with ${signal ?? `code ${String(code)}`}`)
  })
  return childTransport(child)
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

const childTransport = (child: ChildProcess): RunnerTransport => ({
  send: (message) => {
    if (child.connected) child.send(message)
  },
  onMessage: (listener) => {
    child.on("message", listener)
  },
  onClose: (listener) => {
    let closed = false
    const once = () => {
      if (closed) return

      closed = true
      listener()
    }
    child.once("disconnect", once)
    child.once("exit", once)
    child.once("error", once)
  },
  close: () => {
    if (child.connected) child.disconnect()
  }
})
