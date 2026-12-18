import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"

import type { DataUpgradeProgress, ScreenSharingRequest } from "@codevisor/api"
import { macNativeHostAvailable, requestMacScreenSharing } from "@codevisor/automation"
import { MachineRoles } from "@codevisor/cloud-client"
import type { CodevisorDatabaseService } from "@codevisor/db"
import {
  defaultNativeConfigFileSystem,
  loadEncryptionKey,
  makeNativeMcpManager,
  type NativeMcpManager,
  type NativeMcpManagerConfig
} from "@codevisor/mcp"

import { type LinuxDesktops, linuxDesktops } from "./desktop/desktop-boot.js"
import { windowsDesktops } from "./desktop/windows-desktop.js"
import { makeCloudServerControl, startCloudBridge } from "./infra/cloud-bridge.js"
import { makeCloudInbox } from "./infra/cloud-inbox.js"
import { resolveLogsDir } from "./infra/data-dir.js"
import { enabledFeatureFlags } from "./infra/feature-flags.js"
import { makeFleetTickets } from "./infra/fleet-tickets.js"
import { makeMachineEnrollment } from "./infra/machine-enrollment.js"
import { makeMachineLink } from "./infra/machine-link.js"
import { machineReleaseChannel } from "./infra/release-channel.js"
import type { ServerLease } from "./infra/server-lease.js"
import { processShutdown } from "./infra/shutdown-hooks.js"
import {
  installedOAuthClients,
  type InstalledOAuthClients
} from "./plugins/accounts/installed-oauth-clients.js"
import {
  isDevInstance,
  makePluginCatalog,
  startCatalogRefresh,
  type PluginCatalog
} from "./plugins/plugin-catalog.js"
import type { CloudServerControl, VNCDesktops } from "./server-context-types.js"
import { makeSimulators, systemSimulatorEnvironment, type Simulators } from "./simulators.js"
import { field, stringField } from "./unknown-values.js"

export const SERVER_PROCESS_TITLE = "codevisor-server"
export const nativeScreenSharing = (dataDir: string) =>
  process.platform === "darwin"
    ? (request: ScreenSharingRequest) => requestMacScreenSharing(dataDir, request)
    : undefined
export const screenSharingProvider = (
  dataDir: string
): Omit<LinuxDesktops, "desktops"> & {
  readonly screenSharing: ((request: ScreenSharingRequest) => Promise<unknown>) | undefined
  readonly desktops: VNCDesktops | undefined
  readonly makeComputerProvider?: ReturnType<typeof windowsDesktops>["makeComputerProvider"]
} => {
  const native = nativeScreenSharing(dataDir)
  if (native !== undefined) return { screenSharing: native, ...noLinuxDesktops }

  if (process.platform === "win32")
    return { ...noLinuxDesktops, screenSharing: undefined, ...windowsDesktops(dataDir) }

  const cli = join(dirname(fileURLToPath(import.meta.url)), "cli.js")
  return { screenSharing: undefined, ...linuxDesktops({ dataDir, logsDir: resolveLogsDir(), cli }) }
}

const noLinuxDesktops = {
  desktops: undefined,
  desktop: undefined,
  screen: undefined,
  desktopResumed: Promise.resolve()
}

export const canReadFolder = async (path: string): Promise<boolean> => {
  try {
    await readdir(path)
    return true
  } catch {
    return false
  }
}

export const simulatorsProvider = (dataDir: string): Simulators | undefined =>
  process.platform === "darwin"
    ? makeSimulators(systemSimulatorEnvironment, () => macNativeHostAvailable(dataDir))
    : undefined

export const systemNativeMcpManager = (
  config: Omit<NativeMcpManagerConfig, "env" | "fs" | "homedir">
): NativeMcpManager =>
  makeNativeMcpManager({
    ...config,
    env: process.env,
    fs: defaultNativeConfigFileSystem,
    homedir: homedir()
  })
export const serverWorktreeNameStyle = (
  env: Readonly<Record<string, string | undefined>>
): "development" | "production" =>
  env.CODEVISOR_DEV_INSTANCE_ID !== undefined || env.HERDMAN_DEV_INSTANCE_ID !== undefined
    ? "development"
    : "production"

export const SERVER_UPDATE_CHECK_TTL_MS = 15 * 60 * 1_000

export const resolveServeModes = (
  args: Readonly<Record<string, string>>,
  host: string,
  platform: NodeJS.Platform = process.platform
): {
  readonly authMode: "none" | "token"
  readonly directPathMode: "enabled" | "disabled"
  readonly resolvedKind: "local" | "remote"
} => {
  const defaultAuth = platform !== "win32" && host === "127.0.0.1" ? "none" : "token"
  const authMode = args.auth ?? defaultAuth
  if (authMode !== "none" && authMode !== "token") {
    throw new Error("--auth must be either none or token")
  }
  const directPathMode = args["direct-path"] ?? "enabled"
  if (directPathMode !== "enabled" && directPathMode !== "disabled") {
    throw new Error("--direct-path must be either enabled or disabled")
  }
  const kind = args.kind
  if (kind !== undefined && kind !== "local" && kind !== "remote") {
    throw new Error("--kind must be either local or remote")
  }
  return {
    authMode,
    directPathMode,
    resolvedKind: kind ?? (host === "127.0.0.1" ? "local" : "remote")
  }
}

interface ServerWorkingDirectoryOps {
  readonly mkdir: (path: string) => void
  readonly chdir: (path: string) => void
}

export const stabilizeServerWorkingDirectory = (
  databasePath: string,
  ops: ServerWorkingDirectoryOps = {
    mkdir: (path) => mkdirSync(path, { recursive: true }),
    chdir: (path) => process.chdir(path)
  }
): string => {
  const dataDirectory = dirname(databasePath)
  ops.mkdir(dataDirectory)
  ops.chdir(dataDirectory)
  return dataDirectory
}

export const failureMessage = (cause: unknown): string => {
  if (!(cause instanceof Error)) return String(cause)
  if (cause.message === "An error occurred in Effect.tryPromise" && cause.cause !== undefined) {
    return failureMessage(cause.cause)
  }
  return cause.message
}

export const initializeOptionalServerFeature = <A>(
  name: string,
  initialize: () => A,
  report: (message: string) => void = console.error
): A | undefined => {
  try {
    return initialize()
  } catch (cause) {
    report(`${name} unavailable: ${failureMessage(cause)}`)
    return undefined
  }
}

export const initializeOptionalServerFeatureAsync = async <A>(
  name: string,
  initialize: () => Promise<A>,
  report: (message: string) => void = console.error
): Promise<A | undefined> => {
  try {
    return await initialize()
  } catch (cause) {
    report(`${name} unavailable: ${failureMessage(cause)}`)
    return undefined
  }
}

export interface BootScopedDataUpgradeProgress extends DataUpgradeProgress {
  readonly bootId: string
  readonly pid: number
  readonly updatedAt: string
}

export const writeDataUpgradeStatus = (
  path: string,
  bootId: string,
  progress: DataUpgradeProgress
): void => {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  const scoped: BootScopedDataUpgradeProgress = {
    ...progress,
    bootId,
    pid: process.pid,
    updatedAt: new Date().toISOString()
  }
  writeFileSync(temporary, `${JSON.stringify(scoped)}\n`, "utf8")
  renameSync(temporary, path)
}

export const parseProcessId = (value: string | undefined): number | undefined => {
  if (value === undefined || value.length === 0) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

const processIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const LOST_OWNERSHIP_EXIT_CODE = 75

export const exitOnLostOwnership =
  (databasePath: string) =>
  (reason: string): void => {
    console.error(
      `Codevisor server lost ownership of ${databasePath}: ${reason}. Exiting so only one server writes it.`
    )
    process.exit(LOST_OWNERSHIP_EXIT_CODE)
  }

export const monitorOwnerIfAppOwned = (
  ownerPid: number | undefined,
  lease: Pick<ServerLease, "release">
): (() => void) | undefined => {
  if (ownerPid === undefined) return undefined
  return monitorAppOwner({ ownerPid, lease })
}

export const monitorAppOwner = (options: {
  readonly ownerPid: number
  readonly lease: Pick<ServerLease, "release">
  readonly intervalMilliseconds?: number
  readonly isAlive?: (pid: number) => boolean
  readonly stopProcess?: () => void
}): (() => void) => {
  const isAlive = options.isAlive ?? processIsAlive
  const stopProcess = options.stopProcess ?? (() => void processShutdown.exit(0))
  const timer = setInterval(() => {
    if (isAlive(options.ownerPid)) return
    console.log(`Codevisor host app ${options.ownerPid} exited; stopping its local server`)
    clearInterval(timer)
    void options.lease.release().finally(stopProcess)
  }, options.intervalMilliseconds ?? 500)
  timer.unref()
  return () => clearInterval(timer)
}

export { parseServeArgs as parseArgs } from "./startup-progress.js"

const runtimeRoot = (): string => dirname(fileURLToPath(import.meta.url))

export const bundledVersion = (): string | undefined => {
  const override = process.env.CODEVISOR_VERSION ?? process.env.HERDMAN_VERSION
  if (override !== undefined && override.length > 0) {
    return override
  }

  const versionPath = join(runtimeRoot(), "VERSION")
  if (!existsSync(versionPath)) {
    return undefined
  }

  const version = readFileSync(versionPath, "utf8").trim()
  return version.length > 0 ? version : undefined
}

export const bundledBuildMetadata = (): {
  readonly buildNumber?: number
  readonly sourceRevision?: string
} => {
  const metadataPath = join(runtimeRoot(), "BUILD.json")
  if (!existsSync(metadataPath)) return {}
  try {
    const value: unknown = JSON.parse(readFileSync(metadataPath, "utf8"))
    const storedBuildNumber = field(value, "buildNumber")
    const storedSourceRevision = stringField(value, "sourceRevision")
    const buildNumber =
      typeof storedBuildNumber === "number" && Number.isSafeInteger(storedBuildNumber)
        ? storedBuildNumber
        : undefined
    const sourceRevision =
      storedSourceRevision !== undefined && storedSourceRevision.length > 0
        ? storedSourceRevision
        : undefined
    return {
      ...(buildNumber === undefined ? {} : { buildNumber }),
      ...(sourceRevision === undefined ? {} : { sourceRevision })
    }
  } catch {
    return {}
  }
}

export const exitOnSignals = (): void => {
  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130]
  ] as const) {
    process.on(signal, () => void processShutdown.exit(code))
  }
}

export const selfUpdateServeArgs = (options: {
  readonly host: string
  readonly portArgs: ReadonlyArray<string>
  readonly databasePath: string
  readonly serverId: string
  readonly authMode: string
  readonly directPathMode: string
  readonly name: string | undefined
  readonly kind: string | undefined
}): ReadonlyArray<string> => [
  "--host",
  options.host,
  ...options.portArgs,
  "--db",
  options.databasePath,
  "--serverId",
  options.serverId,
  "--auth",
  options.authMode,
  "--direct-path",
  options.directPathMode,
  ...(options.name === undefined ? [] : ["--name", options.name]),
  ...(options.kind === undefined ? [] : ["--kind", options.kind])
]

export const databaseStartupFailure = (error: string): DataUpgradeProgress => ({
  state: "failed",
  id: "database-startup",
  name: "Applying update",
  completed: 0,
  total: 0,
  error
})

export const startMachineNetwork = async (options: {
  readonly databasePath: string
  readonly port: number
  readonly serverId: string
  readonly machineName: string
  readonly icon: Promise<string>
  readonly version: string | undefined
  readonly db: CodevisorDatabaseService
}) => {
  const fleetTickets = makeFleetTickets()
  const cloudInbox = makeCloudInbox()
  const machineRoles = systemMachineRoles()
  const cloudBridgeOptions = {
    fleetCallers: fleetTickets.callers,
    inbox: cloudInbox,
    roles: machineRoles,
    credentialsPath: join(dirname(options.databasePath), "cloud.json"),
    machineName: options.machineName,
    icon: options.icon,
    serverId: options.serverId,
    appVersion: options.version ?? "unknown",
    localBaseUrl: `http://127.0.0.1:${options.port}`,
    env: process.env,
    log: (line: string) => console.error(line),
    releaseChannel: machineReleaseChannel(dirname(options.databasePath), options.db, process.env)
  }
  const cloudBridge = await initializeOptionalServerFeatureAsync("Cloud connection", async () =>
    startCloudBridge(cloudBridgeOptions)
  )
  const cloudControl = makeCloudServerControl(cloudBridgeOptions, cloudBridge)
  processShutdown.add(cloudControl.close)
  const machineName = (): string => cloudControl.machineName() ?? options.machineName
  const machine = {
    id: options.serverId,
    get name() {
      return machineName()
    }
  }
  const machineLink = makeMachineLink({
    self: { id: options.serverId, name: machineName, os: process.platform },
    cloud: {
      deviceId: cloudControl.deviceId,
      machines: cloudControl.machines,
      request: cloudControl.requestGateway
    },
    now: Date.now
  })
  const machineEnrollment = makeMachineEnrollment({
    cloud: cloudControl,
    link: machineLink,
    ...(process.env["CODEVISOR_INSTALL_URL"] === undefined
      ? {}
      : { installUrl: process.env["CODEVISOR_INSTALL_URL"] })
  })
  return {
    cloudControl,
    cloudInbox,
    machine,
    machineLink,
    machineEnrollment,
    machineRoles,
    fleetTickets
  }
}

const systemMachineRoles = (): MachineRoles =>
  new MachineRoles({
    now: () => performance.now(),
    scheduleTimeout: (callback, delayMs) => {
      const timeout = setTimeout(callback, delayMs)
      timeout.unref()
      return () => clearTimeout(timeout)
    },
    log: (line) => console.error(line)
  })

export const bootPluginCatalog = (
  db: CodevisorDatabaseService,
  cloud: Pick<CloudServerControl, "serverUrl" | "cloudFetch">
): PluginCatalog => {
  const cloudUrl = () => cloud.serverUrl?.()
  const catalog = makePluginCatalog({
    dev: isDevInstance(process.env),
    ...(cloud.cloudFetch === undefined ? {} : { fetch: cloud.cloudFetch }),
    execPath: process.execPath,
    enabledFlags: () => enabledFeatureFlags(db)
  })
  startCatalogRefresh(catalog, cloudUrl)
  return catalog
}

export const bootPluginOAuth = (dataDir: string) => ({
  installedClients: bootInstalledOAuthClients(),
  secretKey: loadEncryptionKey(dataDir),
  appScheme: process.env.CODEVISOR_DEV_URL_SCHEME ?? "codevisor"
})

export const bootInstalledOAuthClients = (): InstalledOAuthClients =>
  installedOAuthClients({
    env: process.env,
    dev: isDevInstance(process.env),
    home: homedir(),
    runtimeRoot: runtimeRoot()
  })
