import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { request as sendRequest, type IncomingMessage, type ServerResponse } from "node:http"
import { connect, type Socket } from "node:net"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"

import type {
  CodevisorServerApp,
  CodevisorServerConfig,
  CodevisorServerServices,
  EventFanout,
  RunningCodevisorServer
} from "@codevisor/server/src/server-context-types.js"
import { ServerError } from "@codevisor/server/src/server-context.js"
import { Effect } from "effect"
import ffmpeg from "ffmpeg-static"

import { hostFakeRunner } from "./fake-runner.js"
import { pluginSettings } from "./plugin-catalog.js"
import { withoutInstallers } from "./refusing-installs.js"
import { removeSoon } from "./removing.js"
import { openStandInApp } from "./stand-in-app.js"
import { openStandInGuard, type StandInHost } from "./stand-in-guard.js"
import { desktopSettings } from "./vnc-desktops.js"
import { windowsRunner, stopWindowsServer, windowsBoot } from "./windows-runner.js"

export * from "@codevisor/server/src/server.js"

const binary = process.env["CODEVISOR_BLOOD_SERVER"] ?? ""
const STOP_PATIENCE_MS = 5_000

interface BloodServer {
  readonly port: number
  readonly stop: () => Promise<void>
}

export const startCodevisorServer = (
  services: CodevisorServerServices,
  config: CodevisorServerConfig
): Effect.Effect<RunningCodevisorServer, ServerError> =>
  Effect.tryPromise({
    try: async () => {
      const blood = await startBlood(services, config)
      return {
        close: Effect.promise(blood.stop),
        host: config.host,
        port: blood.port,
        url: `http://${config.host}:${blood.port}`
      }
    },
    catch: (cause) => new ServerError({ operation: "start", message: String(cause) })
  })

export const makeCodevisorServerApp = (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  _fanout: EventFanout
): CodevisorServerApp => {
  const starting = startBlood(services, { ...config, port: 0 })
  starting.catch(() => undefined)
  return {
    handleRequest: (request, response) => void forward(starting, request, response),
    handleConnect: (request, socket, head) => void joinSockets(starting, request, socket, head),
    handleUpgrade: (request, socket, head) => void joinSockets(starting, request, socket, head),
    close: Effect.promise(async () => (await starting).stop())
  }
}

const startBlood = async (
  services: CodevisorServerServices,
  config: CodevisorServerConfig
): Promise<BloodServer> => {
  const runner = await hostFakeRunner(services)
  const folder = mkdtempSync(join(tmpdir(), "cvs-"))
  const file = join(folder, "config.json")
  const settings = settingsFor(services, config, runner.socket)
  const boot = process.platform === "win32" ? windowsBoot(config.bootId) : undefined
  const host = config.updater?.check && (await hostFor(config.updater, settings, folder))
  writeFileSync(
    file,
    JSON.stringify({
      ...settings,
      ...boot,
      buildNumber: config.buildNumber ?? host?.buildNumber,
      updater: host?.settings ?? config.updater
    })
  )
  const [program, ...words] = serverCommand()
  const installs = services.lifecycle !== undefined
  const child = spawn(program, [...words, "--config", file], {
    env: installs ? withoutInstallers(folder) : process.env,
    stdio: ["ignore", "pipe", "pipe"]
  })
  const output = collect(child)
  let port: number | undefined
  const stop = async () => {
    host?.letGo()
    const status = await stopped(child, port, boot?.bootId)
    await runner.close()
    await host?.quit()
    removeSoon(folder)
    if (process.env["BLOOD_SERVER_LOG"]) console.log(output.text())
    if (status !== 0) throw new Error(`The Blood server ended with ${status}: ${output.text()}`)
  }
  try {
    port = await listening(child, output)
    return { port, stop }
  } catch (cause) {
    await stop().catch(() => undefined)
    throw cause
  }
}

const hostFor = (
  updater: NonNullable<CodevisorServerConfig["updater"]>,
  settings: { readonly dataDirectory: string },
  folder: string
): Promise<StandInHost> =>
  process.env["BLOOD_SERVER_IS_BESIDE_APP"] === "1" || process.platform === "win32"
    ? openStandInApp(updater, settings.dataDirectory, folder)
    : openStandInGuard(updater, folder)

const serverCommand = (): readonly [string, ...ReadonlyArray<string>] => {
  const hidden = (process.env["BLOOD_SERVER_HIDES"] ?? "")
    .split(":")
    .filter((path) => existsSync(path))
  const command: [string, ...string[]] = binary.endsWith(".mjs")
    ? [process.execPath, binary]
    : [binary]
  if (hidden.length === 0) return command
  const paths = hidden.map((path) => `(literal ${JSON.stringify(realpathSync(path))})`).join(" ")
  return [
    "/usr/bin/sandbox-exec",
    "-p",
    `(version 1)(allow default)(deny file* process-exec ${paths})`,
    ...command
  ]
}

const settingsFor = (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  socket: string
) => ({
  ...config,
  dataDirectory: dirname(services.attachments.root),
  homeDirectory: config.firstRunProjects?.homeDirectory ?? process.env["HOME"] ?? homedir(),
  repositoriesRoot: process.env["CODEVISOR_REPOS_ROOT"],
  worktreesRoot: process.env["CODEVISOR_WORKTREES_ROOT"] ?? join(homedir(), "codevisor"),
  videoTool: ffmpeg,
  mountTable: process.env["BLOOD_SERVER_MOUNT_TABLE"],
  signIns: services.auth !== undefined,
  machineStats: services.machineStats !== undefined,
  webPages: services.linkPreviews !== undefined || services.toolIcons !== undefined,
  installs: services.lifecycle !== undefined,
  cloud: process.env["BLOOD_SERVER_JOINS_CLOUD"] === "1",
  desktop: process.env["BLOOD_SERVER_USES_DESKTOP"] === "1",
  allowsPlainInstalls: process.env["BLOOD_SERVER_ALLOWS_PLAIN_INSTALLS"] === "1",
  stressesTranscripts: process.env["TRANSCRIPT_STRESS"] === "1",
  tools: services.mcp !== undefined,
  findsTools: services.nativeMcp !== undefined,
  ...pluginSettings(services.pluginCatalog),
  ...desktopSettings(config.desktops),
  ...(process.env["BLOOD_SERVER_HAS_DESKTOPS"] === "1"
    ? { desktopFolder: dirname(services.attachments.root) }
    : {}),
  skillsFolder: services.skills?.dir,
  sharedFilesFolder: services.syncBlobs && dirname(services.syncBlobs.path("0".repeat(64))),
  sharesCredentials: process.env["BLOOD_SERVER_SHARES_CREDENTIALS"] === "1",
  sharesAccounts: process.env["BLOOD_SERVER_SHARES_ACCOUNTS"] === "1",
  signInHosts: JSON.parse(process.env["BLOOD_SERVER_SIGN_IN_HOSTS"] ?? "{}"),
  usageLimitMemory: services.usageLimits !== undefined,
  liveApi: process.env["BLOOD_SERVER_LIVE_API"],
  reporting: JSON.parse(process.env["BLOOD_SERVER_REPORTING"] ?? "{}"),
  sandboxesEveryMs: Number(process.env["BLOOD_SERVER_SANDBOXES_EVERY_MS"] ?? 30_000),
  cliReleases: JSON.parse(process.env["BLOOD_SERVER_CLI_RELEASES"] ?? "{}"),
  installsNativeHost: process.env["BLOOD_SERVER_INSTALLS_NATIVE_HOST"] === "1",
  runner:
    process.platform === "win32" && !binary.endsWith(".mjs") ? windowsRunner(socket) : { socket }
})

const collect = (child: ChildProcess) => {
  let text = ""
  const heard: Array<() => void> = []
  const add = (chunk: Buffer) => {
    text += chunk.toString()
    for (const listener of heard) listener()
  }
  child.stdout?.on("data", add)
  child.stderr?.on("data", (chunk: Buffer) => {
    add(chunk)
    for (const line of chunk.toString().trimEnd().split("\n")) console.error(line)
  })
  return { text: () => text, onText: (listener: () => void) => heard.push(listener) }
}

const listening = (child: ChildProcess, output: ReturnType<typeof collect>): Promise<number> =>
  new Promise((resolve, reject) => {
    output.onText(() => {
      const port = /listening at http:\/\/\S+:(\d+)\r?\n/.exec(output.text())?.[1]
      if (port !== undefined) resolve(Number(port))
    })
    child.once("error", reject)
    child.once("exit", (status) => reject(new Error(`exit ${status}: ${output.text()}`)))
  })

const stopped = async (
  child: ChildProcess,
  port?: number,
  bootId?: string
): Promise<number | string | null> => {
  if (child.exitCode !== null || child.signalCode !== null)
    return child.exitCode ?? child.signalCode
  const ended = new Promise<number | string | null>((resolve) =>
    child.once("exit", (status, signal) => resolve(status ?? signal))
  )
  const impatience = setTimeout(() => child.kill("SIGKILL"), STOP_PATIENCE_MS)
  if (port && bootId) await stopWindowsServer(port, bootId)
  else child.kill("SIGTERM")
  const status = await ended
  clearTimeout(impatience)
  return status
}

const forward = async (
  starting: Promise<BloodServer>,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  const { port } = await starting
  const onward = sendRequest(
    {
      port,
      host: "127.0.0.1",
      path: request.url,
      method: request.method,
      headers: request.headers
    },
    (answer) => {
      response.writeHead(answer.statusCode ?? 500, answer.headers)
      answer.pipe(response)
      answer.once("error", () => response.destroy())
    }
  )
  onward.once("error", () => response.destroy())
  response.once("close", () => {
    request.unpipe(onward)
    request.resume()
    onward.destroy()
  })
  request.pipe(onward)
}

const joinSockets = async (
  starting: Promise<BloodServer>,
  request: IncomingMessage,
  socket: Socket,
  head: Buffer
): Promise<void> => {
  const { port } = await starting
  const onward = connect(port, "127.0.0.1")
  onward.write(rawHead(request))
  onward.write(head)
  socket.pipe(onward).pipe(socket)
  onward.once("error", () => socket.destroy())
  socket.once("error", () => onward.destroy())
  socket.once("close", () => onward.destroy())
  onward.once("close", () => socket.end().resume())
}

const rawHead = (request: IncomingMessage): string => {
  const lines = [`${request.method} ${request.url} HTTP/1.1`]
  for (let at = 0; at < request.rawHeaders.length; at += 2) {
    lines.push(`${request.rawHeaders[at]}: ${request.rawHeaders[at + 1]}`)
  }
  return `${lines.join("\r\n")}\r\n\r\n`
}
