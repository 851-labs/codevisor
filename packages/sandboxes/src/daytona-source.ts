import { usesDefaultImage, type DaytonaAccess } from "./daytona-access.js"
import {
  DAYTONA_SETUP_COMMANDS,
  defaultLinuxImage,
  defaultLinuxSize,
  snapshotKey,
  type DaytonaResources
} from "./daytona-fields.js"
import { builtInWindowsSnapshot } from "./daytona-windows.js"
import type { DaytonaClient, DaytonaSource } from "./daytona.js"
import { numberValue, optionalString, type SandboxFieldValues } from "./fields.js"
import { linuxImageInstall } from "./linux-image.js"
import { SandboxProviderError } from "./provider.js"

export interface DaytonaLinuxPlan {
  readonly source: DaytonaSource
  readonly note?: string
}

export const linuxPlan = async (
  client: DaytonaClient,
  access: DaytonaAccess,
  options: SandboxFieldValues,
  version?: string
): Promise<DaytonaLinuxPlan> => {
  const snapshot = optionalString(options, snapshotKey)
  if (snapshot !== undefined && builtInWindowsSnapshot(snapshot))
    throw new SandboxProviderError("daytona", "Select Windows to start a Daytona Windows snapshot.")

  if (access === "self-hosted" && snapshot !== undefined)
    return { source: { kind: "v0-snapshot", snapshot } }
  if (snapshot !== undefined) return snapshotPlan(client, snapshot, sizeIn(options))
  if (access === "sandboxes" && usesDefaultImage(options))
    return { source: { kind: "base", resources: sizeIn(options) }, note: baseImageNote }

  return { source: imageSource(options, version) }
}

const baseImageNote =
  "This Daytona API key can’t build images, so setup starts from Daytona’s own Linux image. Use a key with write access to Images to start from the image in your profile."

const v0BuiltIns: ReadonlyArray<{
  readonly name: RegExp
  readonly size: DaytonaResources
}> = [
  { name: /^(daytona-small|daytonaio\/sandbox(:.+)?)$/, size: { cpu: 1, memory: 1, disk: 3 } },
  { name: /^daytona-medium$/, size: { cpu: 2, memory: 4, disk: 8 } },
  { name: /^daytona-large$/, size: { cpu: 4, memory: 8, disk: 10 } }
]

const snapshotPlan = async (
  client: DaytonaClient,
  snapshot: string,
  chosen: DaytonaResources
): Promise<DaytonaLinuxPlan> => {
  const builtIn = v0BuiltIns.find(({ name }) => name.test(snapshot))
  if (builtIn) return { source: { kind: "base", resources: chosenOr(chosen, builtIn.size) } }
  if (!isDefaultSize(chosen)) return { source: { kind: "snapshot", snapshot, resources: chosen } }

  const inherited = await client.snapshotSize(snapshot)
  const resources = inherited ?? chosen
  const source: DaytonaSource = { kind: "snapshot", snapshot, resources }
  if (isDefaultSize(resources)) return { source }
  return { source, note: inheritedSizeNote(snapshot, resources) }
}

const inheritedSizeNote = (snapshot: string, { cpu, memory, disk }: DaytonaResources): string =>
  `Using the size of the v0 snapshot ${snapshot}: ${cpu} CPU, ${memory} GB memory, ${disk} GB disk. Images on Daytona v2 have no size, so set it in your profile before Daytona v0 shuts down.`

const chosenOr = (chosen: DaytonaResources, builtIn: DaytonaResources): DaytonaResources =>
  isDefaultSize(chosen) ? builtIn : chosen

const isDefaultSize = ({ cpu, memory, disk }: DaytonaResources): boolean =>
  cpu === defaultLinuxSize.cpu &&
  memory === defaultLinuxSize.memory &&
  disk === defaultLinuxSize.disk

const imageSource = (options: SandboxFieldValues, version?: string): DaytonaSource => ({
  kind: "image",
  image: optionalString(options, "image") ?? defaultLinuxImage,
  setupCommands: version
    ? [...DAYTONA_SETUP_COMMANDS, linuxImageInstall(version)]
    : DAYTONA_SETUP_COMMANDS,
  resources: sizeIn(options)
})

const sizeIn = (options: SandboxFieldValues): DaytonaResources => ({
  cpu: numberValue(options, "cpu", defaultLinuxSize.cpu),
  memory: numberValue(options, "memoryGiB", defaultLinuxSize.memory),
  disk: numberValue(options, "diskGiB", defaultLinuxSize.disk)
})
