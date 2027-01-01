import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { onTestFinished, vi } from "vitest"

import {
  base as codex,
  completedItem,
  done,
  notify,
  startedItem
} from "../runner/codex-scripts.mjs"
import { type Json } from "./reading.js"
import { removeSoon } from "./removing.js"
import { hostChats, type StandInChat, type StandInChats } from "./stand-in-chats.js"
import { openCloud, type CloudAnswer, type StandInCloud } from "./stand-in-cloud.js"
import { openTools } from "./tool-machine.js"
import { windowsEnvironment, windowsStandIn } from "./windows-stand-ins.js"

export const PATIENCE = { timeout: 20_000, interval: 20 }
const START_MS = 20_000
const pathOf = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))

const FAKES = { codex: "fake-codex", claude: "fake-claude" } as const
export const ENVIRONMENT_PATH = "/api/machine/sandboxes/box-1/environment?include=feature-flags"
const NO_PLUGINS = ["mcps", "plugin-accounts"].map((namespace) => ({ namespace, entries: [] }))
const REPOSITORY = "https://example.invalid/team/shop.git"

export interface SandboxOptions {
  readonly codex?: object
  readonly claude?: object
  readonly project?: Readonly<Record<string, unknown>>
  readonly env?: Readonly<Record<string, string>>
  readonly prepare?: (base: string, cloud: StandInCloud) => void
}

export interface RunningSandbox {
  readonly url: string
  readonly output: () => string
  readonly stop: (signal?: NodeJS.Signals) => Promise<void>
}

export const makeSandbox = async (options: SandboxOptions = {}) => {
  const base = realpathSync(mkdtempSync("/tmp/cvs-sandbox-"))
  const running: Array<RunningSandbox> = []
  onTestFinished(async () => {
    for (const machine of running) await machine.stop("SIGKILL")
    removeSoon(base)
  })
  const home = join(base, "home")
  const bin = join(base, "bin")
  const data = join(home, ".codevisor/data")
  const folder = join(home, ".codevisor/project")
  for (const path of [bin, data, folder]) mkdirSync(path, { recursive: true })
  writeScript(join(bin, "shell"), `[ "$1" = "-lc" ] && exec /bin/sh -c "$2"\nexec /usr/bin/env`)
  installAgent(base, bin, "codex", FAKES.codex, options.codex ?? {})
  installAgent(base, bin, "claude", FAKES.claude, options.claude ?? {})
  prepareRepository(folder)

  const cloud = await openCloud()
  onTestFinished(({ task }) => {
    if (task.result?.state === "fail") console.error(storyOf(base, data, running, cloud, chats))
  })
  const deviceId = randomUUID()
  const keys = generateDeviceKeyPair()
  const project = {
    sandboxId: "box-1",
    id: randomUUID(),
    name: "Shop",
    createdAt: "2026-01-01T00:00:00.000Z",
    folderPath: folder,
    harnessId: "codex",
    accountId: "shared-main",
    credentialId: "credential-1",
    ...options.project
  }
  const chats = await hostChats(cloud, project.id, folder)
  cloud.answers.push(({ path }) => {
    if (path === ENVIRONMENT_PATH) return { value: { namespaces: NO_PLUGINS } }
    return path.startsWith("/api/machine/sandbox-credentials/")
      ? projectToken(project.harnessId)
      : undefined
  })
  const assignment = {
    project,
    name: "Box",
    serverUrl: cloud.url,
    deviceId,
    ...keys,
    apiKey: cloud.enroll(deviceId, keys.publicKey),
    chatKey: chats.key
  }
  writeFileSync(join(data, "runner.json"), JSON.stringify(assignment), { mode: 0o600 })

  options.prepare?.(base, cloud)

  const start = async (): Promise<RunningSandbox> => {
    const env = { ...environmentOf(base, home, bin), ...options.env }
    const child = spawn(
      process.env["CODEVISOR_BLOOD_SERVER"] ?? "",
      ["sandbox", "--data-dir", data],
      {
        env,
        cwd: base,
        stdio: ["ignore", "pipe", "pipe"]
      }
    )
    const machine = await listening(child)
    running.push(machine)
    return machine
  }
  return {
    base,
    home,
    data,
    folder,
    project,
    cloud,
    chats,
    deviceId,
    start,
    logOf: (name: keyof typeof FAKES) => entriesOf(join(base, `${name}.jsonl`))
  }
}

export type StandInSandbox = Awaited<ReturnType<typeof makeSandbox>>

export const startSandbox = async (options: SandboxOptions = {}) => {
  const sandbox = await makeSandbox(options)
  const machine = await sandbox.start()
  await sandbox.cloud.waitForLine(sandbox.deviceId)
  return { ...sandbox, machine, ...speaking(sandbox), ...calling(() => machine.url) }
}

export const calling = (url: () => string) => {
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url() + path, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
    })
    const text = await response.text()
    return { status: response.status, body: parsed(text), headers: response.headers }
  }
  return { call, get: (path: string) => call("GET", path) }
}

export const speaking = ({
  chats,
  cloud,
  deviceId
}: {
  chats: StandInChats
  cloud: StandInCloud
  deviceId: string
}) => {
  const send = (chat: StandInChat, command: Record<string, unknown>) =>
    chats.command(deviceId, chat, command)
  const prompt = async (chat: StandInChat, text: string, more: object = {}): Promise<string> => {
    const promptId = randomUUID()
    await send(chat, {
      type: "prompt",
      promptId,
      assignmentId: chat.start["commandId"],
      text,
      ...more
    })
    return promptId
  }
  const isAcknowledged = (itemId: string): boolean =>
    cloud.heard.some(({ frame }) => frame.t === "inbox-ack" && frame.itemIds.includes(itemId))
  const acknowledged = (itemId: string) =>
    vi.waitFor(() => void (isAcknowledged(itemId) || missing(itemId)), PATIENCE)
  return { send, prompt, acknowledged, isAcknowledged }
}

export const greeting = (more: object = {}) => ({
  ...codex,
  turns: {
    hello: [
      startedItem({ type: "agentMessage", id: "message-1" }),
      notify("item/agentMessage/delta", { itemId: "message-1", delta: "Hi there" }),
      completedItem({ type: "agentMessage", id: "message-1", text: "Hi there" }),
      done()
    ],
    ...more
  }
})

export const toolsOf = async (
  sandbox: Awaited<ReturnType<typeof startSandbox>>,
  chat: StandInChat
) => {
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)
  const log = sandbox.logOf("codex")
  const bearerToken = log.findLast(({ env }) => env?.CODEVISOR_MCP_GATEWAY_TOKEN)?.env
    .CODEVISOR_MCP_GATEWAY_TOKEN
  const { url } = log
    .map(({ params }) => params?.config?.mcp_servers?.codevisor)
    .findLast((server) => server?.url !== undefined)
  return openTools({ url, bearerToken })
}

export const turnsEnded = (chat: StandInChat, count = 1) =>
  vi.waitFor(() => {
    const ends = chat.events.filter(
      ({ payload }) => payload["turnState"] === "ended" || payload["stopReason"] !== undefined
    )
    if (ends.length < count)
      throw new Error(
        `Only ${ends.length} turns ended:\n${JSON.stringify(chat.events, null, 1).slice(-3000)}`
      )
    return chat.events
  }, PATIENCE)

const missing = (itemId: string): never => {
  throw new Error(`${itemId} wasn't acknowledged`)
}

const LAST_CALLS = 40

const storyOf = (
  base: string,
  data: string,
  running: ReadonlyArray<RunningSandbox>,
  cloud: StandInCloud,
  { chats }: StandInChats
): string => {
  const acknowledged = new Set(
    cloud.heard.flatMap(({ frame }) => (frame.t === "inbox-ack" ? frame.itemIds : []))
  )
  const records = join(data, "chats.json")
  return [
    ...running.map((machine) => `The sandbox said:\n${machine.output()}`),
    ...["codex", "claude"].map((agent) => {
      const heard = entriesOf(join(base, `${agent}.jsonl`))
      return `${agent} heard:\n${heard.map((entry) => JSON.stringify(entry).slice(0, 300)).join("\n")}`
    }),
    `The chat records: ${existsSync(records) ? readFileSync(records, "utf8") : "none"}`,
    `The cloud was asked: ${cloud.asked
      .slice(-LAST_CALLS)
      .map(({ method, path }) => `${method} ${path}`)
      .join("\n")}`,
    ...[...chats.values()].map(
      ({ id, events }) =>
        `Events of ${id}:\n${events.map((event) => JSON.stringify(event)).join("\n")}`
    ),
    `Items: ${cloud.dropped.map((id) => `${id} ${acknowledged.has(id)}`).join("\n")}`
  ].join("\n\n")
}

const projectToken = (harnessId: string): CloudAnswer => ({
  value: { harnessId, accessToken: "project-token", organizationId: "org-1", planType: "pro" }
})

export const environmentOf = (base: string, home: string, bin: string): Record<string, string> => ({
  HOME: home,
  PATH: `${bin}:/usr/bin:/bin`,
  SHELL: join(bin, "shell"),
  TMPDIR: process.env["TMPDIR"] ?? "/tmp",
  CODEVISOR_BLOOD_RUNNER: process.env["CODEVISOR_BLOOD_RUNNER"] ?? "",
  CODEVISOR_TERMINAL_RESOURCES: pathOf("../../../packages/terminal/resources"),
  CODEVISOR_VIDEO_TOOL: pathOf("../../../packages/files/node_modules/ffmpeg-static/ffmpeg"),
  CODEVISOR_PLUGINS_FOLDER: join(base, "plugins"),
  CODEVISOR_NODE: process.execPath,
  CODEVISOR_CONTAINER_PATH: join(base, "no-container"),
  CODEVISOR_TART_PATH: join(base, "no-tart"),
  ...(process.platform === "win32" ? windowsEnvironment(home, bin) : {})
})

const installAgent = (
  base: string,
  bin: string,
  name: string,
  fake: string,
  script: object
): void => {
  writeFileSync(join(base, `${name}.json`), JSON.stringify(script))
  if (process.platform === "win32") {
    const fixture = new URL(`../runner/${fake}.mjs`, import.meta.url)
    return windowsStandIn(bin, name, fixture, {
      FAKE_AGENT_SCRIPT: join(base, name + ".json"),
      FAKE_AGENT_LOG: join(base, name + ".jsonl")
    })
  }
  const env = `FAKE_AGENT_SCRIPT="${join(base, `${name}.json`)}" FAKE_AGENT_LOG="${join(base, `${name}.jsonl`)}"`
  writeScript(
    join(bin, name),
    `${env} exec "${process.execPath}" "${pathOf(`../runner/${fake}.mjs`)}" "$@"`
  )
}

export const writeScript = (path: string, command: string): void => {
  writeFileSync(path, `#!/bin/sh\n${command}\n`)
  chmodSync(path, 0o755)
}

export const prepareRepository = (folder: string): void => {
  const git = (...words: ReadonlyArray<string>) =>
    execFileSync("git", [
      "-C",
      folder,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.invalid",
      ...words
    ])
  git("init", "-q", "-b", "main")
  writeFileSync(join(folder, "README.md"), "# Shop\n")
  git("add", ".")
  git("commit", "-q", "-m", "Start")
  git("remote", "add", "origin", REPOSITORY)
}

const entriesOf = (path: string): ReadonlyArray<Json> => {
  if (!existsSync(path)) return []
  const lines = readFileSync(path, "utf8").split("\n")
  return lines.filter((line) => line !== "").map((line) => parsed(line))
}

export const runSandbox = (
  base: string,
  words: ReadonlyArray<string>,
  options: { readonly input?: string; readonly env?: Record<string, string> } = {}
) =>
  new Promise<{ readonly code: number | null; readonly output: string }>((resolve) => {
    const env = { ...environmentOf(base, join(base, "home"), join(base, "bin")), ...options.env }
    const child = spawn(process.env["CODEVISOR_BLOOD_SERVER"] ?? "", ["sandbox", ...words], {
      env,
      cwd: base,
      stdio: ["pipe", "pipe", "pipe"]
    })
    let output = ""
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (part: Buffer) => (output += part.toString()))
    child.once("close", (code) => resolve({ code, output }))
    child.stdin.on("error", () => undefined)
    child.stdin.end(options.input ?? "")
  })

const parsed = (text: string): Json => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export const listening = (child: ChildProcess): Promise<RunningSandbox> => {
  let output = ""
  const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()))
  const stop = async (signal: NodeJS.Signals = "SIGTERM"): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    await gone
  }
  return new Promise((resolve, reject) => {
    const giveUp = setTimeout(
      () => reject(new Error(`The sandbox didn't start:\n${output}`)),
      START_MS
    )
    const add = (piece: Buffer): void => {
      output += piece.toString()
      if (process.env["BLOOD_SERVER_LOG"]) process.stdout.write(piece)
      const url = /listening at (http:\/\/\S+)\n/.exec(output)?.[1]
      if (url === undefined) return
      clearTimeout(giveUp)
      resolve({ url, output: () => output, stop })
    }
    child.stdout?.on("data", add)
    child.stderr?.on("data", add)
    child.once("exit", (code, signal) => {
      clearTimeout(giveUp)
      reject(new Error(`The sandbox stopped (${code ?? signal}):\n${output}`))
    })
  })
}
