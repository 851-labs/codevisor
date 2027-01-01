import {
  choiceField,
  optionalString,
  secretField,
  stringValue,
  textField,
  type SandboxFieldValues
} from "./fields.js"
import { NEVER_PAUSE, pauseAfterField, pauseChoices } from "./pausing.js"
import {
  SandboxProviderError,
  type CreatedMachine,
  type ExecRequest,
  type ExecResult,
  type MachinePlatform,
  type ProviderMachineState,
  type SandboxAdapter,
  type SandboxProvider,
  type SandboxProviderDefinition
} from "./provider.js"
import { listedMachine, ownerFilter, tagsToRecord } from "./tags.js"

const linux = { key: "platform", value: "linux" }
const windows = { key: "platform", value: "win32" }
const windowsTemplate = "windows"
const defaultCpus = 4
const memoryPerCpuMiB = 2048
const minimumHours = 24
const hourlyPrice = 0.5
const minimumPrice = minimumHours * hourlyPrice
const sizes = (cpus: ReadonlyArray<number>) =>
  cpus.map((cpu) => ({
    value: String(cpu),
    label: `${cpu} CPUs, ${cpu * 2} GB`
  }))

export const INSTABOX_DEFINITION: SandboxProviderDefinition = {
  id: "instabox",
  displayName: "InstaBox",
  setupInstructions:
    "In the InstaBox dashboard, create a restricted key with machine read, write and delete access and snapshot read access.",
  sandboxNoun: "InstaBox sandbox",
  platform: "linux",
  tested: true,
  accountFields: [
    secretField("apiKey", "API key", { required: true, placeholder: "Paste API key" })
  ],
  profileFields: [
    choiceField(
      "platform",
      "Operating system",
      [
        { value: linux.value, label: "Linux" },
        { value: windows.value, label: "Windows" },
        { value: "darwin", label: `macOS (Pro+, $${minimumPrice} minimum)` }
      ],
      { default: linux.value }
    ),
    textField("snapshot", "Snapshot ID", {
      section: "advanced",
      description: "A snapshot sets the machine size. Choose one for this operating system."
    }),
    choiceField("vcpus", "Size", sizes([2, 4, 8, 16, 32]), {
      default: String(defaultCpus),
      replacedBy: "snapshot",
      visibleWhen: linux
    }),
    choiceField("windowsVcpus", "Size", sizes([4, 8, 16]), {
      default: String(defaultCpus),
      replacedBy: "snapshot",
      visibleWhen: windows,
      description:
        "Windows includes a 64 GB disk and an interactive desktop for Computer Use and screen sharing."
    }),
    pauseAfterField({ never: true })
  ]
}

export interface InstaboxAccount {
  readonly identity: string
  readonly alwaysOn: boolean
  readonly sizes: ReadonlyArray<number>
}

export interface InstaboxWindowsTemplate {
  readonly creatable: boolean
  readonly sizes: ReadonlyArray<number>
}

export interface MacLease {
  readonly hours: number
  readonly hourUSD: number
  readonly minimumUSD: number
}

export interface InstaboxMachine {
  readonly state: string
  readonly template: { readonly id: string }
}

export interface InstaboxCreation {
  readonly templateId?: string
  readonly snapshotId?: string
  readonly metadata: Record<string, string>
  readonly vault: false
  readonly vcpus?: number
  readonly memMiB?: number
  readonly autoSuspendAfterSeconds?: number
  readonly acceptMinimumLease?: true
}

export interface InstaboxClient {
  readonly account: () => Promise<InstaboxAccount>
  readonly windowsTemplate: () => Promise<InstaboxWindowsTemplate | undefined>
  readonly lease: () => Promise<MacLease | undefined>
  readonly snapshotTemplate: (id: string) => Promise<string>
  readonly create: (body: InstaboxCreation) => Promise<Omit<CreatedMachine, "platform">>
  readonly info: (id: string) => Promise<InstaboxMachine | undefined>
  readonly exec: (id: string, request: ExecRequest) => Promise<ExecResult>
  readonly list: (
    metadata: Record<string, string>
  ) => Promise<ReadonlyArray<{ sandboxId: string; metadata: Record<string, string> }>>
  readonly pause: (id: string, shutdown: boolean) => Promise<void>
  readonly start: (id: string, acceptLease: boolean) => Promise<void>
  readonly destroy: (id: string) => Promise<void>
}

export const instaboxAdapter = (clientForKey: (key: string) => InstaboxClient): SandboxAdapter => {
  const clientFor = (values: SandboxFieldValues) => clientForKey(stringValue(values, "apiKey"))
  return {
    definition: INSTABOX_DEFINITION,
    connect: (account) => providerFor(clientFor(account)),
    verify: async (account) => {
      const client = clientFor(account)
      const { identity } = await client.account()
      await client.list(ownerFilter("codevisor-verify"))
      return { identity }
    },
    accountLimits: async (account) => {
      const plan = await clientFor(account)
        .account()
        .catch(() => undefined)
      const maximum = Math.max(defaultCpus, ...(plan?.sizes ?? []))
      return {
        maximums: plan ? { vcpus: maximum, windowsVcpus: maximum } : {},
        choices: { pauseAfter: pauseChoices(plan?.alwaysOn === true) }
      }
    }
  }
}

const providerFor = (client: InstaboxClient): SandboxProvider => ({
  definition: INSTABOX_DEFINITION,
  provisionStages: ["create"],
  streamsOutput: true,
  availability: async (options) => {
    if (options.platform !== windows.value || optionalString(options, "snapshot")) return undefined
    return windowsUnavailable(await client.windowsTemplate(), windowsSize(options))
  },
  create: async (spec, options) => {
    const platform = platformOf(options)
    const source = await sourceFor(client, options, platform)
    const created = await client.create({
      ...source,
      metadata: tagsToRecord(spec.tags),
      vault: false
    })
    return { ...created, platform }
  },
  status: async (id) => ({ state: stateFor(await client.info(id)) }),
  exec: client.exec,
  destroy: client.destroy,
  list: async (owner) =>
    (await client.list(ownerFilter(owner))).flatMap((box) =>
      listedMachine(box.sandboxId, box.metadata)
    ),
  pausing: {
    processes: "kept",
    pause: async (id) => {
      const box = await existing(client, id)
      if (stateFor(box) !== "stopped") await client.pause(id, box.template.id === "macos")
      return { providerMachineId: id }
    },
    wake: async ({ providerMachineId }, _spec, options, reason) => {
      const box = await existing(client, providerMachineId)
      if (box.state === "running") return { providerMachineId }
      const acceptLease = box.template.id === "macos" && reason !== "cleanup"
      if (acceptLease) {
        if (platformOf(options) !== "darwin")
          throw failure("Choose a macOS profile to wake this Mac.")
        await checkLeasePrice(client)
      }
      await client.start(providerMachineId, acceptLease)
      return { providerMachineId }
    }
  }
})

const platformOf = (options: SandboxFieldValues): MachinePlatform => {
  if (options.platform === "darwin" || options.platform === "win32") return options.platform
  return "linux"
}
const failure = (message: string) => new SandboxProviderError("instabox", message)

const existing = async (client: InstaboxClient, id: string) => {
  const machine = await client.info(id)
  if (machine === undefined) throw failure("InstaBox no longer has this machine.")
  return machine
}

const stateFor = (machine: InstaboxMachine | undefined): ProviderMachineState => {
  if (!machine || machine.state === "deleted") return "gone"
  if (machine.state === "running") return "running"
  if (machine.state === "stopped" || machine.state === "suspended") return "stopped"
  if (machine.state === "error")
    throw failure("Check this machine in the InstaBox dashboard. InstaBox reports an error.")
  return "starting"
}

const sourceFor = async (
  client: InstaboxClient,
  options: SandboxFieldValues,
  platform: MachinePlatform
): Promise<Omit<InstaboxCreation, "metadata" | "vault">> => {
  const snapshotId = optionalString(options, "snapshot")
  if (snapshotId !== undefined) await checkSnapshot(client, snapshotId, platform)
  if (platform === "darwin") {
    await checkLeasePrice(client)
    const source = snapshotId === undefined ? { templateId: "macos" } : { snapshotId }
    return { ...source, acceptMinimumLease: true }
  }

  const plan = await client.account()
  if (options.pauseAfter === NEVER_PAUSE && !plan.alwaysOn)
    throw failure("Never requires an InstaBox plan that supports always-on machines.")
  const idle = plan.alwaysOn ? { autoSuspendAfterSeconds: 0 } : {}
  if (snapshotId !== undefined) return { snapshotId, ...idle }
  if (platform === "win32") {
    const vcpus = windowsSize(options)
    const reason = windowsUnavailable(await client.windowsTemplate(), vcpus)
    if (reason) throw failure(reason)
    if (!plan.sizes.includes(vcpus))
      throw failure("Choose a Windows size available on your InstaBox plan.")
    return { templateId: windowsTemplate, vcpus, memMiB: vcpus * memoryPerCpuMiB, ...idle }
  }

  const vcpus = Number(options.vcpus ?? defaultCpus)
  if (!plan.sizes.includes(vcpus))
    throw failure("Choose a Linux size available on your InstaBox plan.")
  return { templateId: "agent-browser", vcpus, memMiB: vcpus * memoryPerCpuMiB, ...idle }
}

const windowsSize = (options: SandboxFieldValues) => Number(options.windowsVcpus ?? defaultCpus)

const windowsUnavailable = (template: InstaboxWindowsTemplate | undefined, vcpus: number) => {
  if (!template?.creatable) return "Windows is unavailable for this InstaBox workspace."
  if (!template.sizes.includes(vcpus))
    return "Choose a size offered by the InstaBox Windows template."
  return undefined
}

const platformForTemplate = (template: string): MachinePlatform => {
  if (template === "macos") return "darwin"
  if (template === windowsTemplate) return "win32"
  return "linux"
}

const checkSnapshot = async (client: InstaboxClient, id: string, platform: MachinePlatform) => {
  const template = await client.snapshotTemplate(id)
  if (platformForTemplate(template) !== platform)
    throw failure("Choose an InstaBox snapshot for the selected operating system.")
}

const checkLeasePrice = async (client: InstaboxClient) => {
  const lease = await client.lease()
  if (!lease) throw failure("Mac leases are unavailable. Check your InstaBox plan.")
  const matches =
    lease.hours === minimumHours &&
    lease.hourUSD === hourlyPrice &&
    lease.minimumUSD === minimumPrice
  if (!matches) throw failure("InstaBox Mac pricing has changed. No lease was accepted.")
}
