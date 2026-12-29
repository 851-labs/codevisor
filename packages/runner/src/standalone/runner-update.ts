import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { rename, rm } from "node:fs/promises"
import { createConnection, createServer } from "node:net"
import { dirname, join } from "node:path"

import { pendingRunner, restartPrevious, startUpdated } from "./runner-activation.js"
import { readStandaloneConfig } from "./standalone-config.js"

const socketPath = (dataDir: string) => join(dataDir, "update.sock")

export const listenForUpdate = async (dataDir: string, pause: () => Promise<void>) => {
  const path = socketPath(dataDir)
  await rm(path, { force: true })
  let updating = false
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => socket.destroy())
    let request = ""
    socket.on("data", (part) => {
      request += part
      if (request.length > 5) socket.destroy()
    })
    socket.once("end", () => {
      if (request !== "pause" || updating) {
        socket.end("busy")
        return
      }
      updating = true
      void pause().then(
        () => {
          server.close()
          socket.end("paused", () => process.exit(0))
        },
        () => {
          updating = false
          socket.end("busy")
        }
      )
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(path, resolve)
  })
}

const drain = (dataDir: string) =>
  new Promise<boolean>((resolve, reject) => {
    const socket = createConnection(socketPath(dataDir))
    socket.end("pause")
    let response = ""
    socket.on("data", (part) => {
      response += part
    })
    socket.once("error", reject)
    socket.once("end", () => resolve(response === "paused"))
  })

const stopIdleLegacyRunner = (dataDir: string) => {
  const lock = statSync(join(dataDir, "runner.lock"), { bigint: true })
  const holders = readFileSync("/proc/locks", "utf8")
    .split("\n")
    .flatMap((line) => {
      const [, kind, , mode, owner, file] = line.split(/\s+/)
      if (kind !== "FLOCK" || mode !== "WRITE" || !file?.endsWith(":" + String(lock.ino))) return []
      const pid = Number(owner)
      if (!Number.isSafeInteger(pid) || pid <= 1) return []
      const proc = "/proc/" + String(pid)
      if (
        statSync(proc).uid !== process.getuid?.() ||
        readFileSync(join(proc, "comm"), "utf8").trim() !== "codevisor-runne"
      )
        return []
      const directory = join(proc, "fd")
      for (const fd of readdirSync(directory)) {
        const opened = statSync(join(directory, fd), { bigint: true, throwIfNoEntry: false })
        if (opened?.dev === lock.dev && opened.ino === lock.ino) return [pid]
      }
      return []
    })
  if (holders.length !== 1) throw new Error("Cannot identify the old runner")
  const chatsPath = join(dataDir, "chats.json")
  if (existsSync(chatsPath)) {
    const { chats } = JSON.parse(readFileSync(chatsPath, "utf8"))
    if (Object.values(chats).some((binding) => Object(binding).promptId)) return false
  }
  process.kill(holders[0]!, "SIGTERM")
  return true
}

export const activateRunner = async (
  dataDir: string,
  stage: string,
  deviceId: string,
  allowIdle: boolean,
  version: string
) => {
  const root = dirname(dataDir)
  const runner = join(root, "runner")
  const backup = join(root, "runner.previous")
  const pending = pendingRunner(dataDir)
  if (existsSync(pending)) throw new Error("A previous update needs recovery")
  if (readStandaloneConfig(dataDir).deviceId !== deviceId) throw new Error("Sandbox changed")
  const build = JSON.parse(readFileSync(join(stage, "BUILD.json"), "utf8"))
  const [base, number] = version.split("-alpha.")
  if (build.version !== base || (number && number !== String(build.buildNumber)))
    throw new Error("The runner archive does not match the requested release")
  writeFileSync(join(stage, "VERSION"), version + "\n")
  await rm(backup, { recursive: true, force: true })
  if (existsSync(join(runner, "RUNNER_UPDATE"))) {
    if (!(await drain(dataDir))) return false
  } else if (!allowIdle || !stopIdleLegacyRunner(dataDir)) return false
  try {
    await rename(runner, pending)
    await rename(stage, runner)
    await startUpdated(dataDir, runner, backup)
  } catch (cause) {
    if (existsSync(pending)) {
      if (existsSync(runner)) await rename(runner, stage)
      await rename(pending, runner)
    }
    restartPrevious(dataDir, runner)
    throw cause
  }
  return true
}
