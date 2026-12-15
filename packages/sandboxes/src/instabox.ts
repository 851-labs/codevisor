import {
  choiceField,
  optionalString,
  secretField,
  stringValue,
  textField,
  type SandboxFieldValues
} from "./fields.js"
import { pauseAfterField } from "./pausing.js"
import {
  SandboxProviderError,
  type CreatedMachine,
  type ExecRequest,
  type ExecResult,
  type ProviderMachineState,
  type SandboxAdapter,
  type SandboxProvider,
  type SandboxProviderDefinition
} from "./provider.js"
import { listedMachine, ownerFilter, tagsToRecord } from "./tags.js"

const linux = { key: "platform", value: "linux" }
const defaultCpus = 4
const memoryPerCpuMiB = 2048
const minimumHours = 24
const hourlyPrice = 0.5
const minimumPrice = minimumHours * hourlyPrice
const sizes = [2, 4, 8, 16, 32].map((cpu) => ({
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
  tested: false,
  accountFields: [
    secretField("apiKey", "API key", { required: true, placeholder: "Paste API key" })
  ],
  profileFields: [
    choiceField(
      "platform",
      "Operating system",
      [
        { value: linux.value, label: "Linux" },
        { value: "darwin", label: `macOS (Pro+, $${minimumPrice} minimum)` }
      ],
      { default: linux.value }
    ),
    textField("snapshot", "Snapshot ID", {
      description: "Optional. Use a snapshot of the selected OS. Linux defaults to agent-browser."
    }),
    choiceField("vcpus", "Size", sizes, {
      default: String(defaultCpus),
      replacedBy: "snapshot",
      visibleWhen: linux
    }),
    pauseAfterField({ never: false })
  ]
}

export interface InstaboxAccount {
  readonly identity: string
  readonly alwaysOn: boolean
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
    accountMaximums: async (account) => {
      const plan = await clientFor(account).account()
      return { vcpus: Math.max(defaultCpus, ...plan.sizes) }
    }
  }
}

const providerFor = (client: InstaboxClient): SandboxProvider => ({
  definition: INSTABOX_DEFINITION,
  provisionStages: ["create"],
  streamsOutput: true,
  create: async (spec, options) => {
    const platform = isMac(options) ? "darwin" : "linux"
    const source = await sourceFor(client, options)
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
        if (!isMac(options)) throw failure("Choose a macOS profile to wake this Mac.")
        await checkLeasePrice(client)
      }
      await client.start(providerMachineId, acceptLease)
      return { providerMachineId }
    }
  }
})

const isMac = (options: SandboxFieldValues) => options.platform === "darwin"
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
  options: SandboxFieldValues
): Promise<Omit<InstaboxCreation, "metadata" | "vault">> => {
  const snapshotId = optionalString(options, "snapshot")
  if (snapshotId !== undefined) await checkSnapshot(client, snapshotId, isMac(options))
  if (isMac(options)) {
    await checkLeasePrice(client)
    const source = snapshotId === undefined ? { templateId: "macos" } : { snapshotId }
    return { ...source, acceptMinimumLease: true }
  }

  const plan = await client.account()
  const idle = plan.alwaysOn ? { autoSuspendAfterSeconds: 0 } : {}
  if (snapshotId !== undefined) return { snapshotId, ...idle }

  const vcpus = Number(options.vcpus ?? defaultCpus)
  if (!plan.sizes.includes(vcpus))
    throw failure("Choose a Linux size available on your InstaBox plan.")
  return { templateId: "agent-browser", vcpus, memMiB: vcpus * memoryPerCpuMiB, ...idle }
}

const checkSnapshot = async (client: InstaboxClient, id: string, macOS: boolean) => {
  const template = await client.snapshotTemplate(id)
  const compatible = macOS ? template === "macos" : template !== "macos"
  if (!compatible) throw failure("Choose an InstaBox snapshot for the selected operating system.")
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
