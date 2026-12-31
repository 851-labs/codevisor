import { defaultLinuxImage, snapshotKey } from "./daytona-fields.js"
import { optionalString, type SandboxFieldValues } from "./fields.js"

export type DaytonaAccess = "self-hosted" | "none" | "sandboxes" | "images"

const replaceKey =
  "In the Daytona dashboard, create a key with write access to Sandboxes and Images, then replace the key in your Daytona provider."

export const noV2Access = `This API key has no access to Daytona v2. ${replaceKey}`

const noImageAccess = `This API key can’t build images on Daytona v2. ${replaceKey} Or leave Image at its default.`

export const accessFor = (permissions: ReadonlyArray<string>): DaytonaAccess => {
  if (!permissions.includes("write:sandboxes")) return "none"
  if (!permissions.includes("write:images")) return "sandboxes"
  return "images"
}

export const linuxUnavailable = (
  access: DaytonaAccess,
  options: SandboxFieldValues
): string | undefined => {
  if (access === "none") return noV2Access
  if (access === "sandboxes" && buildsCustomImage(options)) return noImageAccess
  return undefined
}

const buildsCustomImage = (options: SandboxFieldValues): boolean =>
  optionalString(options, snapshotKey) === undefined && !usesDefaultImage(options)

export const usesDefaultImage = (options: SandboxFieldValues): boolean =>
  (optionalString(options, "image") ?? defaultLinuxImage) === defaultLinuxImage
