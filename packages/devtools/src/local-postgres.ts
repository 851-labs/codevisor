import { type ChildProcess, spawn } from "node:child_process"
import { createWriteStream, type WriteStream } from "node:fs"
import { mkdir, readFile } from "node:fs/promises"
import { createServer } from "node:net"
import { dirname } from "node:path"

import { delay, describeExit, waitForExit } from "./child-processes.ts"
import { captureCommand } from "./commands.ts"
import { pathExists } from "./files.ts"
import type { PostgresBinaries } from "./postgres-artifact.ts"
import { freeKilledPostgresMemory, rememberPostgresMemory } from "./postgres-memory.ts"

export type PostgresDurability = "durable" | "disposable"

export interface LocalPostgresOptions {
  readonly binaries: PostgresBinaries
  readonly dataDirectory: string
  readonly port: number
  readonly durability: PostgresDurability
  readonly logFile?: string
}

export interface LocalPostgres {
  readonly port: number
  readonly process: ChildProcess
  readonly url: (database: string) => string
  readonly stop: () => Promise<void>
}

export const LOCAL_POSTGRES_USER = "postgres"

const killedServersLeaveMemory = process.platform === "darwin"
const readyMessage = "database system is ready to accept connections"
const stopGraceMs = 5_000
const leftoverPollMs = 100
const leftoverPolls = 50
const disposableSettings = ["fsync=off", "synchronous_commit=off", "full_page_writes=off"]

export async function startLocalPostgres(options: LocalPostgresOptions): Promise<LocalPostgres> {
  if (killedServersLeaveMemory) await freeKilledPostgresMemory()
  await initializeCluster(options.binaries, options.dataDirectory)
  await stopLeftoverServer(options.dataDirectory)
  const log = await openLog(options.logFile)
  const server = spawn(options.binaries.postgres, serverArguments(options), {
    stdio: ["ignore", "ignore", "pipe"]
  })
  await serverReady(server, log)
  if (killedServersLeaveMemory) await rememberPostgresMemory(options.dataDirectory)
  return {
    port: options.port,
    process: server,
    url: (database) => localPostgresUrl(options.port, database),
    stop: () => stopServer(server, log)
  }
}

export function localPostgresUrl(port: number, database: string): string {
  return `postgres://${LOCAL_POSTGRES_USER}:${LOCAL_POSTGRES_USER}@127.0.0.1:${port}/${database}`
}

export function ephemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      const port = typeof address === "object" && address !== null ? address.port : 0
      probe.close(() => resolve(port))
    })
  })
}

async function initializeCluster(binaries: PostgresBinaries, dataDirectory: string): Promise<void> {
  if (await pathExists(`${dataDirectory}/PG_VERSION`)) return

  await mkdir(dataDirectory, { recursive: true })
  await captureCommand(
    binaries.initdb,
    [
      `--pgdata=${dataDirectory}`,
      `--username=${LOCAL_POSTGRES_USER}`,
      "--auth=trust",
      "--encoding=UTF8",
      "--no-locale",
      "--no-sync",
      "--no-instructions"
    ],
    {},
    "inherit"
  )
}

async function openLog(path: string | undefined): Promise<WriteStream | undefined> {
  if (path === undefined) return undefined

  await mkdir(dirname(path), { recursive: true })
  return createWriteStream(path, { flags: "a" })
}

function serverArguments(options: LocalPostgresOptions): Array<string> {
  const settings = [
    "listen_addresses=127.0.0.1",
    "unix_socket_directories=",
    "max_connections=200",
    ...(options.durability === "disposable" ? disposableSettings : [])
  ]
  return [
    "-D",
    options.dataDirectory,
    "-p",
    String(options.port),
    ...settings.flatMap((setting) => ["-c", setting])
  ]
}

function serverReady(server: ChildProcess, log: WriteStream | undefined): Promise<void> {
  let output = ""
  return new Promise((resolve, reject) => {
    server.stderr?.setEncoding("utf8")
    server.stderr?.on("data", (chunk: string) => {
      log?.write(chunk)
      if (output.length < readyMessage.length * 64) output += chunk
      if (output.includes(readyMessage)) resolve()
    })
    void waitForExit(server).then(
      (status) => reject(new Error(`Postgres exited (${describeExit(status)}): ${output.trim()}`)),
      reject
    )
  })
}

async function stopServer(server: ChildProcess, log: WriteStream | undefined): Promise<void> {
  if (server.exitCode === null && server.signalCode === null) {
    server.kill("SIGINT")
    const escalation = setTimeout(() => server.kill("SIGKILL"), stopGraceMs)
    await waitForExit(server)
    clearTimeout(escalation)
  }
  log?.end()
}

async function stopLeftoverServer(dataDirectory: string): Promise<void> {
  const pid = await leftoverPid(dataDirectory)
  if (pid === undefined) return

  process.kill(pid, "SIGINT")
  for (let poll = 0; poll < leftoverPolls && (await ownsDataDirectory(pid, dataDirectory)); poll++)
    await delay(leftoverPollMs)
}

async function leftoverPid(dataDirectory: string): Promise<number | undefined> {
  const lockFile = await readFile(`${dataDirectory}/postmaster.pid`, "utf8").catch(() => undefined)
  const pid = Number.parseInt(lockFile?.split("\n")[0] ?? "", 10)
  if (!Number.isInteger(pid) || pid <= 0) return undefined

  return (await ownsDataDirectory(pid, dataDirectory)) ? pid : undefined
}

async function ownsDataDirectory(pid: number, dataDirectory: string): Promise<boolean> {
  const command = await captureCommand("ps", ["-o", "command=", "-p", String(pid)]).catch(() => "")
  return command.includes("postgres") && command.includes(dataDirectory)
}
