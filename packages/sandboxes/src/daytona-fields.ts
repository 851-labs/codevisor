import { defaultWindowsSize, windowsSizes } from "./daytona-windows.js"
import {
  choiceField,
  numberField,
  secretField,
  textField,
  urlField,
  type SandboxFieldMaximums
} from "./fields.js"
import { pauseAfterField } from "./pausing.js"
import type { SandboxProviderDefinition } from "./provider.js"

export const DAYTONA_DEFAULT_API_URL = "https://app.daytona.io/api"

export const DAYTONA_SETUP_COMMANDS: ReadonlyArray<string> = [
  "apt-get update && apt-get install -y --no-install-recommends curl ca-certificates git sudo procps && rm -rf /var/lib/apt/lists/*"
]

export const linux = { key: "platform", value: "linux" }
export const mac = { key: "platform", value: "darwin" }
export const windows = { key: "platform", value: "win32" }
export const defaultMacImage = "base-macos"
export const defaultLinuxImage = "debian:bookworm-slim"
export const snapshotKey = "snapshot"
export const defaultLinuxSize: DaytonaResources = { cpu: 2, memory: 4, disk: 10 }

export const defaultMaximums = {
  cpu: 4,
  memoryGiB: 8,
  diskGiB: 10
} satisfies SandboxFieldMaximums

export interface DaytonaResources {
  readonly cpu: number
  readonly memory: number
  readonly disk: number
}

export const DAYTONA_DEFINITION: SandboxProviderDefinition = {
  id: "daytona",
  displayName: "Daytona",
  setupInstructions:
    "Create a project API key that can write and delete Sandboxes and write Images.",
  sandboxNoun: "Daytona sandbox",
  platform: "linux",
  tested: true,
  accountFields: [
    secretField("apiKey", "API key", {
      required: true,
      placeholder: "Paste API key",
      help: "Linux needs write and delete access to Sandboxes and write access to Images. Add read access to Limits for larger sizes. Windows also needs the key allowed on Daytona v0."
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
      default: defaultMacImage,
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
      default: defaultLinuxImage,
      replacedBy: snapshotKey,
      help: "A public Debian or Ubuntu image with a version tag. Codevisor adds curl, git and sudo."
    }),
    textField(snapshotKey, "Snapshot", {
      section: "advanced",
      supportsImageInstall: true,
      visibleWhen: linux,
      description: "The name of an image in your Daytona project, used instead of the image above.",
      help: "Daytona v2 keeps your v0 snapshots as images with the same name. An image has no size, so set CPU, memory and disk here. On self-hosted Daytona, the snapshot sets them."
    }),
    numberField("cpu", "CPUs", {
      visibleWhen: linux,
      default: defaultLinuxSize.cpu,
      min: 1,
      steps: [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64],
      fallbackMax: defaultMaximums.cpu
    }),
    numberField("memoryGiB", "Memory", {
      visibleWhen: linux,
      default: defaultLinuxSize.memory,
      min: 1,
      steps: [1, 2, 4, 8, 16, 32, 64, 128, 256],
      fallbackMax: defaultMaximums.memoryGiB,
      unit: "GB"
    }),
    numberField("diskGiB", "Disk", {
      visibleWhen: linux,
      default: defaultLinuxSize.disk,
      min: 1,
      steps: [1, 2, 5, 10, 20, 30, 50, 100, 200, 500],
      fallbackMax: defaultMaximums.diskGiB,
      unit: "GB"
    }),
    pauseAfterField({ never: true })
  ]
}
