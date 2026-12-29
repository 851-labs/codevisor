import { spawn, type ChildProcess } from "node:child_process"
import { closeSync, openSync } from "node:fs"
import { rename } from "node:fs/promises"
import { dirname, join } from "node:path"

const startupDeadlineMs = 2 * 60_000
const connectionDeadlineMs = 3 * 60_000

export const pendingRunner = (dataDir: string) => join(dirname(dataDir), "runner.pending")

export const startUpdated = async (dataDir: string, runner: string, backup: string) => {
  const child = launch(dataDir, runner, true)
  try {
    await verifyStartup(child)
    await rename(pendingRunner(dataDir), backup)
    if (child.connected) child.send("committed")
  } finally {
    if (child.connected) child.disconnect()
    child.unref()
  }
}

export const restartPrevious = (dataDir: string, runner: string) => {
  const child = launch(dataDir, runner, false)
  child.once("error", (cause) => console.error("Failed to relaunch runner", cause))
  child.unref()
}

export const activationHandshake = () => {
  const committed = Promise.withResolvers<void>()
  if (!process.connected) exitUncommittedRunner()
  process.once("disconnect", exitUncommittedRunner)
  process.once("message", (message) => {
    if (message !== "committed") return
    process.off("disconnect", exitUncommittedRunner)
    committed.resolve()
  })
  return {
    onState: (state: string) => {
      if (!process.connected) return
      if (state === "connecting") process.send?.("ready")
      if (state === "connected") process.send?.("connected")
    },
    committed: committed.promise
  }
}

const exitUncommittedRunner = () => process.exit(1)

const launch = (dataDir: string, runner: string, verify: boolean) => {
  const log = openSync(join(dataDir, "runner.log"), "a", 0o600)
  try {
    return spawn(
      "flock",
      [
        "-w",
        "20",
        "-F",
        join(dataDir, "runner.lock"),
        join(runner, "bin/codevisor-runner"),
        "--data-dir",
        dataDir,
        ...(verify ? ["--verify-update"] : [])
      ],
      { detached: true, stdio: verify ? ["ignore", log, log, "ipc"] : ["ignore", log, log] }
    )
  } finally {
    closeSync(log)
  }
}

const verifyStartup = (child: ChildProcess) =>
  new Promise<void>((resolve, reject) => {
    let phase: "startup" | "connection" | "expired" = "startup"
    const expire = () => {
      console.error(`Runner update timed out during ${phase}`)
      phase = "expired"
      child.kill("SIGKILL")
    }
    let timeout = setTimeout(expire, startupDeadlineMs)
    const failed = () => {
      clearTimeout(timeout)
      reject(new Error("The updated runner failed to connect"))
    }
    child.once("error", failed)
    child.once("exit", failed)
    child.on("message", (message) => {
      if (phase === "expired") return
      if (message === "ready" && phase === "startup") {
        phase = "connection"
        clearTimeout(timeout)
        timeout = setTimeout(expire, connectionDeadlineMs)
      }
      if (message !== "connected") return
      clearTimeout(timeout)
      resolve()
    })
  })
