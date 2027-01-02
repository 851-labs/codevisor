import { type ChildProcess, execFileSync, spawn, type StdioOptions } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { delay, waitForExit, type ExitStatus } from "./child-processes.ts"
import { runCommand, type CommandRunner } from "./commands.ts"
import type { CloudDevDatabase } from "./dev-cloud-database.ts"
import type { DevelopmentLayout } from "./dev-layout.ts"
import { devNetCloudVariables } from "./dev-net.ts"
import type { DevRelayNet } from "./dev-relays.ts"
import { type OnDemandPort, openOnDemandPort } from "./on-demand-port.ts"
import { findAvailablePort, isPortAvailable, parsePort } from "./ports.ts"
import { rebuildOnChange, type SourceRebuilds, workspaceSources } from "./source-rebuilds.ts"

export const CLOUD_WRANGLER_BUILD_CONDITIONS = "@codevisor/source,workerd,worker,browser"

export interface CloudDevInstance {
  readonly cloudExtraVariables: Array<string>
  readonly cloudPersistPath: string
  readonly cloudPort: number
  readonly cloudServerPort: number
  readonly hostedMcpPort: number
  readonly cloudUrl: string
}

export interface CloudDevStack {
  readonly exited: Promise<ExitStatus>
  readonly running: () => boolean
  readonly kill: (signal?: NodeJS.Signals) => void
}

type Environment = Readonly<Record<string, string | undefined>>

const cloudApps = ["apps/cloud", "apps/mcp"]
const cloudPortBase = 41_000
const cloudPortRange = 10_000
const cloudServerPorts = { base: 12_000, range: 8_000 }
const readinessAttempts = 240
const readinessPollMilliseconds = 250

export function cloudWranglerEnvironment(
  environment: Environment = process.env
): Record<string, string | undefined> {
  return {
    X_LOCAL_OBSERVABILITY: "false",
    ...environment,
    WRANGLER_BUILD_CONDITIONS: CLOUD_WRANGLER_BUILD_CONDITIONS
  }
}

export async function readCloudDevVariables(
  repoRoot: string,
  capture?: CommandRunner["capture"]
): Promise<Record<string, string>> {
  for (const candidate of await devVariableFiles(repoRoot, capture)) {
    const content = await readFile(candidate, "utf8").catch(() => undefined)
    if (content !== undefined) return parseDevVariables(content)
  }
  return {}
}

export async function resolveCloudDevInstance(options: {
  readonly environment: Environment
  readonly instanceHash: string
  readonly layout: Pick<DevelopmentLayout, "wrangler">
  readonly repoRoot: string
}): Promise<CloudDevInstance> {
  const variables = await readCloudDevVariables(options.repoRoot)
  const cloudPort = await cloudPortFor(options.environment, options.instanceHash)
  const cloudServerPort = await cloudServerPortFor(options.instanceHash, cloudPort)
  return {
    cloudExtraVariables: Object.entries(variables)
      .filter(([key]) => !key.startsWith("CODEVISOR_DEV_"))
      .flatMap(([key, value]) => ["--var", `${key}:${value}`]),
    cloudPersistPath: options.layout.wrangler,
    cloudPort,
    cloudServerPort,
    hostedMcpPort: await hostedMcpPortFor(cloudPort, cloudServerPort),
    cloudUrl: `http://localhost:${cloudPort}`
  }
}

export async function buildCloudServer(repoRoot: string): Promise<void> {
  await runCommand("bun", ["run", "--cwd", "apps/cloud", "build:generated"], { cwd: repoRoot })
  await Promise.all([
    runCommand("bun", ["run", "--cwd", "apps/cloud", "build:server"], { cwd: repoRoot }),
    runCommand("bun", ["run", "--cwd", "apps/mcp", "build"], { cwd: repoRoot })
  ])
}

interface CloudDevOptions {
  readonly cloud: CloudDevInstance
  readonly net: DevRelayNet
  readonly listensBeyondLoopback: boolean
  readonly repoRoot: string
  readonly worktreeName: string
  readonly watch: boolean
  readonly stdio: StdioOptions
}

export function spawnCloudDev(options: {
  readonly cloud: CloudDevInstance
  readonly database: CloudDevDatabase | undefined
  readonly net: DevRelayNet
  readonly listensBeyondLoopback: boolean
  readonly repoRoot: string
  readonly worktreeName: string
  readonly watch?: boolean
  readonly logFile?: string
}): CloudDevStack {
  const resolved: CloudDevOptions = {
    ...options,
    cloud: {
      ...options.cloud,
      cloudExtraVariables: [
        ...options.cloud.cloudExtraVariables,
        ...devNetCloudVariables(options.net)
      ]
    },
    watch: options.watch ?? true,
    stdio: cloudStdio(options.logFile)
  }
  const processes = [
    spawnRealtime(resolved),
    ...(options.database === undefined ? [] : [spawnCloudServer(resolved, options.database)])
  ]
  const helpers: Array<Promise<{ readonly stop: () => void }>> =
    options.database === undefined
      ? []
      : [serveHostedMcp(resolved), ...(resolved.watch ? [rebuildCloudOnChange(resolved)] : [])]
  for (const helper of helpers) helper.catch((error) => console.error(error))
  return {
    exited: Promise.race(processes.map(waitForExit)).catch(failedToStart),
    running: () => processes.every((child) => child.exitCode === null && child.signalCode === null),
    kill: (signal = "SIGTERM") => {
      for (const child of processes) child.kill(signal)
      for (const helper of helpers) helper.then(({ stop }) => stop()).catch(() => {})
    }
  }
}

function cloudStdio(logFile: string | undefined): StdioOptions {
  if (logFile === undefined) return "inherit"

  const log = openSync(logFile, "a")
  return ["ignore", log, log]
}

function spawnRealtime(options: CloudDevOptions): ChildProcess {
  const { cloud } = options
  return spawn(
    "bun",
    [
      "x",
      "wrangler",
      "dev",
      ...(options.listensBeyondLoopback ? ["--ip", "0.0.0.0"] : []),
      "--port",
      String(cloud.cloudPort),
      "--persist-to",
      cloud.cloudPersistPath,
      "--local-upstream",
      new URL(cloud.cloudUrl).host,
      "--var",
      "DEV_AUTH:1",
      "--var",
      `HOOKS_BASE_URL:${cloud.cloudUrl}/hooks`,
      "--var",
      `CLOUD_URL:${cloudServerUrl(cloud)}`,
      "--var",
      `FORWARD_UNMATCHED_TO:${cloudServerUrl(cloud)}`,
      "--var",
      `FORWARD_MCP_TO:${hostedMcpUrl(cloud)}`,
      ...cloud.cloudExtraVariables,
      "--show-interactive-dev-session=false"
    ],
    {
      cwd: join(options.repoRoot, "apps/realtime"),
      env: cloudWranglerEnvironment(),
      stdio: options.stdio
    }
  )
}

export function devSandboxKey(directory: string, configured?: string): string {
  if (configured) return configured
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, "sandbox-secrets.key")
  try {
    writeFileSync(path, "1:" + randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 })
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
  }
  return readFileSync(path, "utf8").trim()
}

function spawnCloudServer(options: CloudDevOptions, database: CloudDevDatabase): ChildProcess {
  const { cloud, repoRoot, stdio } = options
  const appDirectory = join(repoRoot, "apps/cloud")
  const variables = wranglerVariables(cloud.cloudExtraVariables)
  const key = devSandboxKey(
    cloud.cloudPersistPath,
    variables.SANDBOX_SECRETS_KEY ?? process.env.SANDBOX_SECRETS_KEY
  )
  const server = spawn(
    "node",
    ["--enable-source-maps", ...(options.watch ? ["--watch-path=dist"] : []), "dist/server.mjs"],
    {
      cwd: appDirectory,
      env: {
        ...process.env,
        ...variables,
        SANDBOX_SECRETS_KEY: key,
        CLOUD_DATABASE_URL: database.connectionString,
        PUBLIC_BASE_URL: cloud.cloudUrl,
        INSTANCE_NAME: `Codevisor Cloud (${options.worktreeName})`,
        DEV_AUTH: "1",
        REALTIME_URL: `http://127.0.0.1:${cloud.cloudPort}`,
        ...advertisedEndpoints(process.env, cloud),
        HOST: "127.0.0.1",
        PORT: String(cloud.cloudServerPort)
      },
      stdio
    }
  )
  return server
}

function spawnHostedMcp(options: CloudDevOptions, port: number): ChildProcess {
  const { cloud, repoRoot, stdio } = options
  const appDirectory = join(repoRoot, "apps/mcp")
  return spawn(
    "node",
    ["--enable-source-maps", ...(options.watch ? ["--watch-path=dist"] : []), "dist/server.mjs"],
    {
      cwd: appDirectory,
      env: {
        ...process.env,
        PUBLIC_BASE_URL: cloud.cloudUrl,
        CLOUD_URL: cloudServerUrl(cloud),
        REALTIME_URL: `http://127.0.0.1:${cloud.cloudPort}`,
        DATA_DIR: join(cloud.cloudPersistPath, "hosted-mcp"),
        HOST: "127.0.0.1",
        PORT: String(port)
      },
      stdio
    }
  )
}

function serveHostedMcp(options: CloudDevOptions): Promise<OnDemandPort> {
  return openOnDemandPort({
    port: options.cloud.hostedMcpPort,
    hosts: ["127.0.0.1"],
    start: (port) => spawnHostedMcp(options, port)
  })
}

async function rebuildCloudOnChange({ repoRoot }: CloudDevOptions): Promise<SourceRebuilds> {
  const build = (app: string) =>
    runCommand("bun", ["run", "--cwd", app, "build:server"], { cwd: repoRoot })
  return rebuildOnChange({
    folders: await workspaceSources(repoRoot, cloudApps),
    build: () => Promise.all(cloudApps.map(build)),
    failed: () => console.error("The cloud didn't build; its last build keeps running.")
  })
}

export async function prepareCloudSession(options: {
  readonly cloudProcess: CloudDevStack
  readonly cloudUrl: string
  readonly sharedEnvironment: Record<string, string | undefined>
}): Promise<boolean> {
  try {
    options.sharedEnvironment.CODEVISOR_DEV_CLOUD_TOKEN = await signInToDevCloud(
      options.cloudProcess,
      options.cloudUrl
    )
    console.log(
      `\nCloud dev instance ready at ${options.cloudUrl}\n  Device approvals: ${options.cloudUrl}/device\n`
    )
    return true
  } catch (error) {
    console.error(
      `Cloud dev instance unavailable (${error instanceof Error ? error.message : String(error)}); continuing without it.`
    )
    return false
  }
}

export async function signInToDevCloud(
  cloudProcess: CloudDevStack,
  cloudUrl: string
): Promise<string> {
  if (!(await waitForCloud(cloudProcess, cloudUrl))) throw new Error("the cloud exited on startup")

  return devLoginToken(cloudUrl)
}

async function devVariableFiles(
  repoRoot: string,
  capture?: CommandRunner["capture"]
): Promise<Array<string>> {
  const candidates = [join(repoRoot, "apps/cloud/.dev.vars")]
  try {
    const mainRoot = resolve(repoRoot, (await gitCommonDir(repoRoot, capture)).trim(), "..")
    if (mainRoot !== repoRoot) candidates.push(join(mainRoot, "apps/cloud/.dev.vars"))
  } catch {}
  return candidates
}

async function gitCommonDir(repoRoot: string, capture?: CommandRunner["capture"]): Promise<string> {
  if (capture !== undefined) return capture("git", ["rev-parse", "--git-common-dir"])

  return execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: repoRoot, encoding: "utf8" })
}

function parseDevVariables(content: string): Record<string, string> {
  const variables: Record<string, string> = {}
  for (const line of content.split("\n")) {
    const trimmed = line.trim()
    const separator = trimmed.indexOf("=")
    if (trimmed === "" || trimmed.startsWith("#") || separator === -1) continue

    variables[trimmed.slice(0, separator).trim()] = trimmed
      .slice(separator + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1")
  }
  return variables
}

async function cloudPortFor(environment: Environment, instanceHash: string): Promise<number> {
  const requested = parsePort(environment.CODEVISOR_DEV_CLOUD_PORT, "CODEVISOR_DEV_CLOUD_PORT")
  if (requested === undefined) {
    const preferred =
      cloudPortBase + (Number.parseInt(instanceHash.slice(0, 8), 16) % cloudPortRange)
    return findAvailablePort(preferred, cloudPortBase, cloudPortRange)
  }
  if (!(await isPortAvailable(requested))) {
    throw new Error(
      `CODEVISOR_DEV_CLOUD_PORT ${requested} is already in use; stop its owner or choose a different explicit port.`
    )
  }
  return requested
}

async function waitForCloud(cloudProcess: CloudDevStack, cloudUrl: string): Promise<boolean> {
  for (let attempt = 0; attempt < readinessAttempts; attempt += 1) {
    if (!cloudProcess.running()) return false
    if (await isHealthy(`${cloudUrl}/.well-known/codevisor`)) return true

    await delay(readinessPollMilliseconds)
  }
  return true
}

async function isHealthy(url: string): Promise<boolean> {
  try {
    return (await fetch(url)).ok
  } catch {
    return false
  }
}

async function devLoginToken(cloudUrl: string): Promise<string> {
  const response = await fetch(`${cloudUrl}/dev/login`, { method: "POST" })
  if (!response.ok) throw new Error(`dev login returned ${response.status}`)

  const body: unknown = await response.json()
  if (!hasToken(body)) throw new Error("dev login returned no token")
  return body.token
}

function hasToken(body: unknown): body is { token: string } {
  return (
    typeof body === "object" && body !== null && "token" in body && typeof body.token === "string"
  )
}

function cloudServerUrl(cloud: CloudDevInstance): string {
  return `http://127.0.0.1:${cloud.cloudServerPort}`
}

function hostedMcpUrl(cloud: CloudDevInstance): string {
  return `http://127.0.0.1:${cloud.hostedMcpPort}`
}

async function cloudServerPortFor(instanceHash: string, cloudPort: number): Promise<number> {
  const preferred =
    cloudServerPorts.base + (Number.parseInt(instanceHash.slice(0, 8), 16) % cloudServerPorts.range)
  const port = await findAvailablePort(preferred, cloudServerPorts.base, cloudServerPorts.range)
  if (port !== cloudPort) return port
  return findAvailablePort(port + 1, cloudServerPorts.base, cloudServerPorts.range)
}

async function hostedMcpPortFor(cloudPort: number, cloudServerPort: number): Promise<number> {
  let port = cloudServerPort
  do {
    port = await findAvailablePort(port + 1, cloudServerPorts.base, cloudServerPorts.range)
  } while (port === cloudPort || port === cloudServerPort)
  return port
}

const failedToStart = (): ExitStatus => ({ code: 1, signal: null })

export function advertisedEndpoints(
  environment: NodeJS.ProcessEnv,
  ports: { readonly cloudPort: number; readonly cloudServerPort: number }
): { ADVERTISED_API_URL: string; ADVERTISED_REALTIME_URL: string } {
  return {
    ADVERTISED_API_URL:
      environment.CODEVISOR_DEV_ADVERTISED_API_URL ?? `http://127.0.0.1:${ports.cloudServerPort}`,
    ADVERTISED_REALTIME_URL:
      environment.CODEVISOR_DEV_ADVERTISED_REALTIME_URL ?? `http://127.0.0.1:${ports.cloudPort}`
  }
}

export function wranglerVariables(flags: ReadonlyArray<string>): Record<string, string> {
  const variables: Record<string, string> = {}
  for (let index = 0; index + 1 < flags.length; index += 2) {
    const pair = flags[index + 1]!
    const separator = pair.indexOf(":")
    if (flags[index] === "--var" && separator > 0) {
      variables[pair.slice(0, separator)] = pair.slice(separator + 1)
    }
  }
  return variables
}
