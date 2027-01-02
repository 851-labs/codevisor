import type {
  SandboxField,
  SandboxFieldChoice,
  SandboxFieldMaximums,
  SandboxFieldValues
} from "./fields.js"
import type { SandboxMoving } from "./moving.js"
import type { SandboxPausing } from "./pausing.js"

export const SANDBOX_PROVIDER_IDS = [
  "tart",
  "tart-orchard",
  "apple-container",
  "e2b",
  "modal",
  "vercel",
  "daytona",
  "instabox",
  "runpod"
] as const
export type SandboxProviderId = (typeof SANDBOX_PROVIDER_IDS)[number]

export type SandboxReleaseChannel = "stable" | "alpha"
export type MachinePlatform = "linux" | "darwin" | "win32"

export interface SandboxTags {
  readonly owner: string
  readonly machine: string
}

export interface CreateSpec {
  readonly linuxServerVersion?: string | undefined
  readonly name: string
  readonly tags: SandboxTags
}

export interface CreatedMachine {
  readonly waitUntilReady?: () => Promise<void>
  readonly providerMachineId: string
  readonly platform: MachinePlatform
  readonly expiresAt?: string
  readonly preinstalled?: boolean
  readonly notes?: ReadonlyArray<string>
}

export type ProviderMachineState = "starting" | "running" | "stopped" | "gone"

export interface ProviderMachineStatus {
  readonly state: ProviderMachineState
  readonly expiresAt?: string
}

export interface ListedMachine {
  readonly providerMachineId: string
  readonly tags: SandboxTags
}

export type OutputStream = "stdout" | "stderr"

export interface ExecRequest {
  readonly script: string
  readonly shell?: "powershell"
  readonly stdin?: string
  readonly timeoutMs?: number
  readonly onOutput?: (stream: OutputStream, text: string) => void
}

export type ProvisionStage = "tart" | "container" | "image" | "create" | "boot"

export interface ProvisionProgress {
  readonly stage: (stage: ProvisionStage) => void
  readonly log: (line: string) => void
  readonly output: (stream: OutputStream, text: string) => void
}

export interface ProvisionPlan {
  readonly releaseChannel?: SandboxReleaseChannel
  readonly stages: ReadonlyArray<ProvisionStage>
  readonly preinstalled: boolean
}

export interface ExecResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface GuiEndpoint {
  readonly vncUrl: string
}

export interface SnapshotRef {
  readonly snapshotId: string
}

export interface SandboxProviderDefinition {
  readonly id: SandboxProviderId
  readonly displayName: string
  readonly setupInstructions?: string
  readonly sandboxNoun: string
  readonly platform: MachinePlatform
  readonly tested: boolean
  readonly accountFields: ReadonlyArray<SandboxField>
  readonly profileFields: ReadonlyArray<SandboxField>
}

export interface SandboxAccountIdentity {
  readonly identity?: string
  readonly resolved?: SandboxFieldValues
}

export interface ProviderProject {
  readonly id: string
  readonly name: string
}

export interface SandboxProvider {
  readonly definition: SandboxProviderDefinition
  readonly provisionStages: ReadonlyArray<ProvisionStage>
  readonly streamsOutput: boolean
  readonly ephemeralInstallDir?: string
  supportsLinuxImage?(options: SandboxFieldValues): boolean
  availability?(options: SandboxFieldValues): Promise<string | undefined>
  capacity?(options: SandboxFieldValues): Promise<string | undefined>
  plan?(options: SandboxFieldValues, releaseChannel?: SandboxReleaseChannel): Promise<ProvisionPlan>
  prepare?(
    options: SandboxFieldValues,
    plan: ProvisionPlan,
    progress: ProvisionProgress
  ): Promise<SandboxFieldValues>
  create(
    spec: CreateSpec,
    options: SandboxFieldValues,
    progress?: ProvisionProgress
  ): Promise<CreatedMachine>
  readonly exec: (providerMachineId: string, request: ExecRequest) => Promise<ExecResult>
  readonly status: (providerMachineId: string) => Promise<ProviderMachineStatus>
  readonly destroy: (providerMachineId: string) => Promise<void>
  readonly list: (owner: string) => Promise<ReadonlyArray<ListedMachine>>
  readonly resume?: (providerMachineId: string) => Promise<void>
  readonly gui?: (providerMachineId: string) => Promise<GuiEndpoint>
  readonly snapshot?: (providerMachineId: string) => Promise<SnapshotRef>
  readonly pausing?: SandboxPausing
  readonly moving?: SandboxMoving
}

export interface SandboxProfileLimits {
  readonly maximums: SandboxFieldMaximums
  readonly choices?: Readonly<Record<string, ReadonlyArray<SandboxFieldChoice>>>
}

export interface SandboxAdapter {
  readonly definition: SandboxProviderDefinition
  readonly connect: (account: SandboxFieldValues) => SandboxProvider
  readonly verify?: (account: SandboxFieldValues) => Promise<SandboxAccountIdentity>
  readonly projectOf?: (account: SandboxFieldValues) => Promise<ProviderProject | undefined>
  readonly hostMaximums?: () => SandboxFieldMaximums
  readonly accountChoices?: (
    account: SandboxFieldValues
  ) => Promise<Readonly<Record<string, ReadonlyArray<SandboxFieldChoice>>>>
  readonly accountLimits?: (account: SandboxFieldValues) => Promise<SandboxProfileLimits>
  readonly accountMaximums?: (account: SandboxFieldValues) => Promise<SandboxFieldMaximums>
}

export class SandboxProviderError extends Error {
  override readonly name = "SandboxProviderError"

  constructor(
    readonly provider: SandboxProviderId,
    message: string
  ) {
    super(message)
  }
}

export class SandboxChoiceNeeded extends Error {
  override readonly name = "SandboxChoiceNeeded"

  constructor(
    readonly field: SandboxField,
    message: string
  ) {
    super(message)
  }
}

export const planProvision = async (
  provider: SandboxProvider,
  options: SandboxFieldValues,
  releaseChannel: SandboxReleaseChannel
): Promise<ProvisionPlan> => {
  const plan = await provider.plan?.(options, releaseChannel)
  return { ...(plan ?? { stages: provider.provisionStages, preinstalled: false }), releaseChannel }
}
