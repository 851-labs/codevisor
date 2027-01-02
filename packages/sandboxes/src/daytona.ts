import { randomUUID } from "node:crypto"

import { shellQuote } from "./bootstrap.js"
import { linuxUnavailable, type DaytonaAccess } from "./daytona-access.js"
import {
  DAYTONA_DEFAULT_API_URL,
  DAYTONA_DEFINITION,
  DAYTONA_SETUP_COMMANDS,
  defaultMacImage,
  defaultMaximums,
  linux,
  mac,
  windows,
  type DaytonaResources
} from "./daytona-fields.js"
import { linuxPlan } from "./daytona-source.js"
import { windowsCreateError, windowsSnapshot, windowsUnavailable } from "./daytona-windows.js"
import {
  optionalString,
  stringValue,
  type SandboxFieldMaximums,
  type SandboxFieldValues
} from "./fields.js"
import type { SandboxMoving } from "./moving.js"
import type { SandboxPausing } from "./pausing.js"
import {
  SandboxProviderError,
  type CreatedMachine,
  type CreateSpec,
  type ExecRequest,
  type ExecResult,
  type ProviderMachineState,
  type SandboxAccountIdentity,
  type SandboxAdapter,
  type SandboxProvider,
  type ProviderProject
} from "./provider.js"
import { listedMachine, ownerFilter, tagsToRecord } from "./tags.js"

export { DAYTONA_DEFAULT_API_URL, DAYTONA_DEFINITION, DAYTONA_SETUP_COMMANDS }

export interface DaytonaSandboxLimits {
  readonly regionId?: string
  readonly sandboxClass?: "windows" | "container"
  readonly maxCpu?: number
  readonly maxMemoryGiB?: number
  readonly maxDiskGiB?: number
}

interface DaytonaImageSource {
  readonly kind: "image"
  readonly image: string
  readonly setupCommands: ReadonlyArray<string>
  readonly resources: DaytonaResources
}

export interface DaytonaSnapshotSource {
  readonly kind: "snapshot"
  readonly snapshot: string
  readonly resources: DaytonaResources
}

export type DaytonaV2Source =
  | DaytonaImageSource
  | DaytonaSnapshotSource
  | { readonly kind: "base"; readonly resources: DaytonaResources }

export type DaytonaV0Source =
  | DaytonaImageSource
  | { readonly kind: "v0-snapshot"; readonly snapshot: string }
  | { readonly kind: "windows"; readonly snapshot: string }

export type DaytonaSource = DaytonaV2Source | DaytonaV0Source

export interface DaytonaCreateRequest<Source = DaytonaSource> {
  readonly source: Source
  readonly labels: Record<string, string>
  readonly idempotencyKey: string
  readonly autoStopMinutes: number
}

export interface DaytonaSandboxInfo {
  readonly id: string
  readonly state?: string
  readonly labels: Readonly<Record<string, string>>
}

export interface DaytonaCreated extends DaytonaSandboxInfo {
  readonly note?: string
  readonly waitUntilReady?: () => Promise<void>
}

export interface DaytonaMacRequest {
  readonly image: string
  readonly reservation?: string
  readonly labels: Record<string, string>
  readonly idempotencyKey: string
}

interface DaytonaMachines {
  readonly info: (id: string) => Promise<DaytonaSandboxInfo | undefined>
  readonly start: (id: string, reason?: "user" | "cleanup") => Promise<void>
  readonly stop: (id: string) => Promise<void>
  readonly remove: (id: string) => Promise<void>
}

export interface DaytonaMacClient extends DaytonaMachines {
  readonly create: (
    request: DaytonaMacRequest
  ) => Promise<Pick<CreatedMachine, "providerMachineId" | "waitUntilReady">>
  readonly exec: (id: string, request: ExecRequest, timeoutMs: number) => Promise<ExecResult>
  readonly keepAlive: (id: string, untilMs: number) => Promise<string | undefined>
}

export interface DaytonaClient extends DaytonaMachines {
  readonly mac?: DaytonaMacClient
  readonly moving?: SandboxMoving
  readonly create: (
    request: DaytonaCreateRequest,
    onLog: (line: string) => void
  ) => Promise<DaytonaCreated>
  readonly upload: (sandboxId: string, path: string, content: string) => Promise<void>
  readonly run: (sandboxId: string, command: string, timeoutMs: number) => Promise<ExecResult>
  readonly runWindows: (id: string, request: ExecRequest, timeoutMs: number) => Promise<ExecResult>
  readonly list: (labels: Record<string, string>) => Promise<ReadonlyArray<DaytonaSandboxInfo>>
  readonly keepAlive: (id: string, untilMs: number) => Promise<string | undefined>
  readonly access: () => Promise<DaytonaAccess>
  readonly snapshotSize: (name: string) => Promise<DaytonaResources | undefined>
  readonly verify: () => Promise<string | undefined>
  readonly project?: () => Promise<ProviderProject | undefined>
  readonly sandboxLimits: () => Promise<ReadonlyArray<DaytonaSandboxLimits>>
}

export interface DaytonaCredentials {
  readonly apiKey: string
  readonly apiUrl: string
  readonly target?: string
}

const defaultExecTimeoutMs = 10 * 60 * 1000
const millisecondsPerSecond = 1000
const neverAutoStop = 0

export const daytonaAdapter = (
  connectClient: (credentials: DaytonaCredentials) => DaytonaClient
): SandboxAdapter => {
  const clientFor = (account: SandboxFieldValues) => connectClient(credentialsFor(account))
  return {
    definition: DAYTONA_DEFINITION,
    connect: (account) =>
      makeDaytonaProvider(clientFor(account), optionalString(account, "target")),
    verify: async (account) => identityFor(await clientFor(account).verify()),
    projectOf: async (account) => clientFor(account).project?.(),
    accountMaximums: async (account) => ({
      ...defaultMaximums,
      ...maximumsIn(await reportedLimits(clientFor(account)), optionalString(account, "target"))
    })
  }
}

const reportedLimits = async (
  client: DaytonaClient
): Promise<ReadonlyArray<DaytonaSandboxLimits>> => {
  try {
    return await client.sandboxLimits()
  } catch {
    return []
  }
}

export const makeDaytonaProvider = (client: DaytonaClient, target?: string): SandboxProvider => ({
  definition: DAYTONA_DEFINITION,
  provisionStages: ["create"],
  streamsOutput: false,
  supportsLinuxImage: (options) => options.platform === linux.value,
  availability: async (options) => {
    if (options.platform === windows.value)
      return windowsUnavailable(await reportedLimits(client), target, windowsSnapshot(options))
    if (options.platform === mac.value) return macUnavailable(client, options)
    return linuxUnavailable(await client.access(), options)
  },
  create: async (spec, options, progress) => {
    if (options.platform === mac.value) {
      const reservation = optionalString(options, "reservation")
      const reason = macUnavailable(client, options)
      if (reason) throw failure(reason)
      const created = await macClient(client).create({
        image: optionalString(options, "macImage") ?? defaultMacImage,
        labels: tagsToRecord(spec.tags),
        idempotencyKey: spec.tags.machine,
        ...(reservation === undefined ? {} : { reservation })
      })
      return {
        ...created,
        providerMachineId: macMachineId(created.providerMachineId),
        platform: "darwin"
      }
    }

    const progressLog = (line: string) => progress?.log(line)
    if (options.platform === windows.value)
      return createWindows(client, spec, windowsSnapshot(options), progressLog, target)
    return createLinux(client, spec, options, progressLog)
  },
  exec: async (sandboxId, request) => {
    const timeoutMs = request.timeoutMs ?? defaultExecTimeoutMs
    if (isMac(sandboxId)) return macClient(client).exec(rawId(sandboxId), request, timeoutMs)
    if (request.shell === "powershell") return client.runWindows(sandboxId, request, timeoutMs)
    return runAsRoot(client, sandboxId, request.script, timeoutMs, request.stdin)
  },
  status: async (id) => ({ state: stateFor(await machines(client, id).info(rawId(id))) }),
  resume: async (id) => {
    if (isMac(id)) throw failure("Wake this Mac explicitly from its macOS profile.")
    await client.start(id)
  },
  destroy: (id) => machines(client, id).remove(rawId(id)),
  list: async (owner) =>
    (await client.list(ownerFilter(owner))).flatMap((sandbox) =>
      listedMachine(sandbox.id, sandbox.labels)
    ),
  pausing: daytonaPausing(client),
  ...(client.moving === undefined ? {} : { moving: client.moving })
})

const createWindows = async (
  client: DaytonaClient,
  spec: CreateSpec,
  snapshot: string,
  onLog: (line: string) => void,
  target?: string
): Promise<CreatedMachine> => {
  const reason = windowsUnavailable(await reportedLimits(client), target, snapshot)
  if (reason) throw failure(reason)

  const sandbox = await client
    .create(requestFor({ kind: "windows", snapshot }, spec), onLog)
    .catch((cause: unknown) => {
      throw windowsCreateError(cause)
    })
  return { providerMachineId: sandbox.id, platform: "win32" }
}

const createLinux = async (
  client: DaytonaClient,
  spec: CreateSpec,
  options: SandboxFieldValues,
  onLog: (line: string) => void
): Promise<CreatedMachine> => {
  const access = await client.access()
  const reason = linuxUnavailable(access, options)
  if (reason) throw failure(reason)

  const { source, note } = await linuxPlan(client, access, options, spec.linuxServerVersion)
  const created = await client.create(requestFor(source, spec), onLog)
  const notes = [note, created.note].filter((line) => line !== undefined)
  return {
    providerMachineId: created.id,
    platform: "linux",
    ...(notes.length === 0 ? {} : { notes }),
    waitUntilReady: async () => {
      await created.waitUntilReady?.()
      if (source.kind === "base") await prepareBase(client, created.id)
    }
  }
}

const requestFor = (source: DaytonaSource, { tags }: CreateSpec): DaytonaCreateRequest => ({
  source,
  labels: tagsToRecord(tags),
  idempotencyKey: tags.machine,
  autoStopMinutes: neverAutoStop
})

const prepareBase = async (client: DaytonaClient, id: string): Promise<void> => {
  const setup = DAYTONA_SETUP_COMMANDS.join(" && ")
  const { exitCode, stderr } = await runAsRoot(client, id, setup, defaultExecTimeoutMs)
  if (exitCode !== 0) throw failure(`Installing curl, git and sudo failed: ${stderr.trim()}`)
}

const runAsRoot = async (
  client: DaytonaClient,
  id: string,
  script: string,
  timeoutMs: number,
  stdin?: string
): Promise<ExecResult> => {
  const input = await uploadedStdin(client, id, stdin)
  return client.run(id, rootCommand(script, input, timeoutMs), timeoutMs)
}

const macPrefix = "macos:"
export const macMachineId = (id: string) => macPrefix + id
const isMac = (id: string) => id.startsWith(macPrefix)
const rawId = (id: string) => (isMac(id) ? id.slice(macPrefix.length) : id)
const failure = (message: string) => new SandboxProviderError("daytona", message)

const macRequiresCloud = "Use the default Daytona Cloud API URL for macOS."

const macUnavailable = (client: DaytonaClient, options: SandboxFieldValues) => {
  if (options.platform !== mac.value) return undefined
  if (!client.mac) return macRequiresCloud
  if (options.reservation === "new")
    return "Enter an existing Mac reservation ID or leave it blank."
  return undefined
}

const macClient = (client: DaytonaClient): DaytonaMacClient => {
  if (!client.mac) throw failure(macRequiresCloud)
  return client.mac
}

const machines = (client: DaytonaClient, id: string): DaytonaMachines => {
  if (isMac(id)) return macClient(client)
  return client
}

const daytonaPausing = (client: DaytonaClient): SandboxPausing => ({
  processes: "stopped",
  pause: async (id) => {
    await machines(client, id).stop(rawId(id))
    return { providerMachineId: id }
  },
  wake: async ({ providerMachineId: id }, _spec, options, reason) => {
    if (isMac(id) && options.platform !== mac.value) {
      throw failure("Choose a macOS profile to wake this Mac.")
    }
    await machines(client, id).start(rawId(id), reason)
    return { providerMachineId: id }
  },
  keepAlive: async (id, untilMs) => {
    if (!isMac(id)) return client.keepAlive(id, untilMs)
    return macClient(client).keepAlive(rawId(id), untilMs)
  }
})

const maximumsIn = (
  limits: ReadonlyArray<DaytonaSandboxLimits>,
  region: string | undefined
): SandboxFieldMaximums => {
  const containers = limits.filter((entry) => entry.sandboxClass !== "windows")
  const inRegion = containers.filter((entry) => entry.regionId === region)
  const applying = inRegion.length > 0 ? inRegion : containers
  return {
    ...lowest(
      "cpu",
      applying.map((entry) => entry.maxCpu)
    ),
    ...lowest(
      "memoryGiB",
      applying.map((entry) => entry.maxMemoryGiB)
    ),
    ...lowest(
      "diskGiB",
      applying.map((entry) => entry.maxDiskGiB)
    )
  }
}

const lowest = (key: string, limits: ReadonlyArray<number | undefined>): SandboxFieldMaximums => {
  const known = limits.filter((limit) => limit !== undefined)
  return known.length === 0 ? {} : { [key]: Math.min(...known) }
}

const credentialsFor = (account: SandboxFieldValues): DaytonaCredentials => {
  const target = optionalString(account, "target")
  return {
    apiKey: stringValue(account, "apiKey"),
    apiUrl: optionalString(account, "apiUrl") ?? DAYTONA_DEFAULT_API_URL,
    ...(target === undefined ? {} : { target })
  }
}

interface ScriptInput {
  readonly path: string
  readonly cleanup: ReadonlyArray<string>
}

const uploadedStdin = async (
  client: DaytonaClient,
  sandboxId: string,
  stdin: string | undefined
): Promise<ScriptInput> => {
  if (stdin === undefined) return { path: "/dev/null", cleanup: [] }

  const path = `/tmp/codevisor-stdin-${randomUUID()}`
  await client.upload(sandboxId, path, stdin)
  return { path, cleanup: [`rm -f ${shellQuote(path)}`] }
}

const rootCommand = (script: string, input: ScriptInput, timeoutMs: number): string => {
  const seconds = Math.max(1, Math.ceil(timeoutMs / millisecondsPerSecond))
  const lines = [
    'as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }',
    `as_root timeout -s KILL ${seconds} sh -c ${shellQuote(script)} <${shellQuote(input.path)}`,
    "status=$?",
    ...input.cleanup,
    "exit $status"
  ]
  return `sh -c ${shellQuote(lines.join("\n"))}`
}

const machineStates: Readonly<Record<string, ProviderMachineState>> = {
  started: "running",
  stopped: "stopped",
  archived: "stopped",
  paused: "stopped",
  destroyed: "gone",
  destroying: "gone",
  error: "gone",
  build_failed: "gone"
}

const stateFor = (sandbox: DaytonaSandboxInfo | undefined): ProviderMachineState => {
  if (sandbox === undefined) return "gone"

  return machineStates[sandbox.state ?? ""] ?? "starting"
}

const identityFor = (email: string | undefined): SandboxAccountIdentity =>
  email === undefined ? {} : { identity: email }
