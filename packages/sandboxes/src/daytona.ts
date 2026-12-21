import { randomUUID } from "node:crypto"

import { shellQuote } from "./bootstrap.js"
import {
  builtInWindowsSnapshot,
  defaultWindowsSize,
  windowsCreateError,
  windowsSizes,
  windowsSnapshot,
  windowsUnavailable
} from "./daytona-windows.js"
import {
  choiceField,
  numberField,
  numberValue,
  optionalString,
  secretField,
  stringValue,
  textField,
  urlField,
  type SandboxFieldMaximums,
  type SandboxFieldValues
} from "./fields.js"
import { linuxImageInstall } from "./linux-image.js"
import { pauseAfterField, type SandboxPausing } from "./pausing.js"
import {
  SandboxProviderError,
  type CreatedMachine,
  type ExecRequest,
  type ExecResult,
  type ProviderMachineState,
  type SandboxAccountIdentity,
  type SandboxAdapter,
  type SandboxProvider,
  type SandboxProviderDefinition
} from "./provider.js"
import { listedMachine, ownerFilter, tagsToRecord } from "./tags.js"

export const DAYTONA_DEFAULT_API_URL = "https://app.daytona.io/api"

export const DAYTONA_SETUP_COMMANDS: ReadonlyArray<string> = [
  "apt-get update && apt-get install -y --no-install-recommends curl ca-certificates git sudo procps && rm -rf /var/lib/apt/lists/*"
]

const linux = { key: "platform", value: "linux" }
const mac = { key: "platform", value: "darwin" }
const windows = { key: "platform", value: "win32" }
const macImage = "base-macos"
const snapshotKey = "snapshot"
const defaultMaxCpus = 4
const defaultMaxMemoryGiB = 8
const defaultMaxDiskGiB = 10

export const DAYTONA_DEFINITION: SandboxProviderDefinition = {
  id: "daytona",
  displayName: "Daytona",
  setupInstructions: "Create a project key with Sandboxes access. Enable v0 for Linux or Windows.",
  sandboxNoun: "Daytona sandbox",
  platform: "linux",
  tested: true,
  accountFields: [
    secretField("apiKey", "API key", {
      required: true,
      placeholder: "Paste API key",
      help: "Enable v0 access for Linux and Windows. Custom Windows snapshots also need snapshot read access."
    }),
    urlField("apiUrl", "API URL", {
      section: "advanced",
      default: DAYTONA_DEFAULT_API_URL,
      description: "Change this only for self-hosted sandboxes. macOS requires Daytona Cloud."
    }),
    textField("target", "Region", {
      placeholder: "us",
      description: "Leave blank to let Daytona choose.",
      help: "Choose a region with capacity for your operating system."
    })
  ],
  profileFields: [
    choiceField(
      "platform",
      "Operating system",
      [
        { value: linux.value, label: "Linux" },
        { value: windows.value, label: "Windows" },
        { value: mac.value, label: "macOS" }
      ],
      { default: linux.value }
    ),
    choiceField("windowsSize", "Size", windowsSizes, {
      default: defaultWindowsSize,
      visibleWhen: windows,
      replacedBy: "windowsSnapshot"
    }),
    textField("windowsSnapshot", "Windows snapshot", {
      section: "advanced",
      visibleWhen: windows,
      description: "A snapshot sets the size. Use a signed-in desktop for screen sharing."
    }),
    textField("macImage", "macOS image", {
      section: "advanced",
      visibleWhen: mac,
      default: macImage,
      help: "A Daytona macOS image name or ID. The base image includes Xcode."
    }),
    textField("reservation", "Mac reservation ID", {
      visibleWhen: mac,
      description:
        "Daytona can charge for a new Mac reservation on start or wake if auto-reserve is on. Pausing won’t cancel it.",
      help: "Choose an existing reservation for creation or leave empty to let Daytona choose."
    }),
    textField("image", "Image", {
      section: "advanced",
      supportsImageInstall: true,
      visibleWhen: linux,
      default: "debian:bookworm-slim",
      replacedBy: snapshotKey,
      help: "A public Debian or Ubuntu image with a version tag. Codevisor adds curl, git and sudo."
    }),
    textField(snapshotKey, "Snapshot", {
      section: "advanced",
      supportsImageInstall: true,
      visibleWhen: linux,
      description: "A snapshot sets the image, CPU, memory and disk.",
      help: "A Daytona snapshot to start from instead of the image. CPU, memory and disk then come from the snapshot."
    }),
    numberField("cpu", "CPUs", {
      visibleWhen: linux,
      default: 2,
      min: 1,
      steps: [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64],
      fallbackMax: defaultMaxCpus,
      replacedBy: snapshotKey
    }),
    numberField("memoryGiB", "Memory", {
      visibleWhen: linux,
      default: 4,
      min: 1,
      steps: [1, 2, 4, 8, 16, 32, 64, 128, 256],
      fallbackMax: defaultMaxMemoryGiB,
      replacedBy: snapshotKey,
      unit: "GB"
    }),
    numberField("diskGiB", "Disk", {
      visibleWhen: linux,
      default: 10,
      min: 1,
      steps: [1, 2, 5, 10, 20, 30, 50, 100, 200, 500],
      fallbackMax: defaultMaxDiskGiB,
      replacedBy: snapshotKey,
      unit: "GB"
    }),
    pauseAfterField({ never: true })
  ]
}

export interface DaytonaResources {
  readonly cpu: number
  readonly memory: number
  readonly disk: number
}

export interface DaytonaSandboxLimits {
  readonly regionId: string
  readonly sandboxClass?: "windows" | "container"
  readonly maxCpu?: number
  readonly maxMemoryGiB?: number
  readonly maxDiskGiB?: number
}

export type DaytonaSource =
  | {
      readonly kind: "image"
      readonly image: string
      readonly setupCommands: ReadonlyArray<string>
      readonly resources: DaytonaResources
    }
  | { readonly kind: "snapshot"; readonly snapshot: string }
  | { readonly kind: "windows"; readonly snapshot: string }

export interface DaytonaCreateRequest {
  readonly source: DaytonaSource
  readonly labels: Record<string, string>
  readonly autoStopMinutes: number
}

export interface DaytonaSandboxInfo {
  readonly id: string
  readonly state?: string
  readonly labels: Readonly<Record<string, string>>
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
  readonly create: (
    request: DaytonaCreateRequest,
    onLog: (line: string) => void
  ) => Promise<DaytonaSandboxInfo>
  readonly upload: (sandboxId: string, path: string, content: string) => Promise<void>
  readonly run: (sandboxId: string, command: string, timeoutMs: number) => Promise<ExecResult>
  readonly runWindows: (id: string, request: ExecRequest, timeoutMs: number) => Promise<ExecResult>
  readonly list: (labels: Record<string, string>) => Promise<ReadonlyArray<DaytonaSandboxInfo>>
  readonly email: () => Promise<string | undefined>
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
    verify: async (account) => {
      const client = clientFor(account)
      await client.list(ownerFilter("codevisor-verify"))
      return identityFor(await client.email())
    },
    accountMaximums: async (account) => ({
      ...defaultMaximums,
      ...maximumsIn(await reportedLimits(clientFor(account)), optionalString(account, "target"))
    })
  }
}

const defaultMaximums: SandboxFieldMaximums = {
  cpu: defaultMaxCpus,
  memoryGiB: defaultMaxMemoryGiB,
  diskGiB: defaultMaxDiskGiB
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
    return macUnavailable(client, options)
  },
  create: async (spec, options, progress) => {
    if (options.platform === mac.value) {
      const reservation = optionalString(options, "reservation")
      const reason = macUnavailable(client, options)
      if (reason) throw failure(reason)
      const created = await macClient(client).create({
        image: optionalString(options, "macImage") ?? macImage,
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

    const source = sourceFor(options, spec.linuxServerVersion)
    if (source.kind === "windows") {
      const reason = windowsUnavailable(await reportedLimits(client), target, source.snapshot)
      if (reason) throw failure(reason)
    }
    const sandbox = await client
      .create(
        {
          source,
          labels: tagsToRecord(spec.tags),
          autoStopMinutes: neverAutoStop
        },
        (line) => progress?.log(line)
      )
      .catch((cause: unknown) => {
        if (source.kind === "windows") throw windowsCreateError(cause)
        throw cause
      })
    return {
      providerMachineId: sandbox.id,
      platform: source.kind === "windows" ? "win32" : "linux"
    }
  },
  exec: async (sandboxId, request) => {
    const timeoutMs = request.timeoutMs ?? defaultExecTimeoutMs
    if (isMac(sandboxId)) return macClient(client).exec(rawId(sandboxId), request, timeoutMs)
    if (request.shell === "powershell") return client.runWindows(sandboxId, request, timeoutMs)
    const input = await uploadedStdin(client, sandboxId, request.stdin)
    return client.run(sandboxId, rootCommand(request.script, input, timeoutMs), timeoutMs)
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
  pausing: daytonaPausing(client)
})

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
    if (!isMac(id)) return undefined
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

const sourceFor = (options: SandboxFieldValues, version?: string): DaytonaSource => {
  if (options.platform === windows.value)
    return { kind: "windows", snapshot: windowsSnapshot(options) }
  const snapshot = optionalString(options, snapshotKey)
  if (snapshot && builtInWindowsSnapshot(snapshot))
    throw failure("Select Windows to start a Daytona Windows snapshot.")
  if (snapshot !== undefined) return { kind: "snapshot", snapshot }

  return {
    kind: "image",
    image: stringValue(options, "image"),
    setupCommands: version
      ? [...DAYTONA_SETUP_COMMANDS, linuxImageInstall(version)]
      : DAYTONA_SETUP_COMMANDS,
    resources: {
      cpu: numberValue(options, "cpu", 2),
      memory: numberValue(options, "memoryGiB", 4),
      disk: numberValue(options, "diskGiB", 10)
    }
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
