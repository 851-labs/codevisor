import type { DaytonaSandboxLimits } from "./daytona.js"
import { optionalString, type SandboxFieldValues } from "./fields.js"

const sizes = [
  { value: "windows-small", label: "Small", cpu: 1, memory: 4, disk: 30 },
  { value: "windows-medium", label: "Medium", cpu: 2, memory: 8, disk: 50 },
  { value: "windows-large", label: "Large", cpu: 4, memory: 16, disk: 50 }
]

export const windowsSizes = sizes.map(({ value, label, cpu, memory, disk }) => ({
  value,
  label:
    label +
    " · " +
    cpu +
    (cpu === 1 ? " CPU" : " CPUs") +
    ", " +
    memory +
    " GB, " +
    disk +
    " GB disk"
}))

export const defaultWindowsSize = "windows-medium"

export const windowsSnapshot = (options: SandboxFieldValues): string =>
  optionalString(options, "windowsSnapshot") ??
  optionalString(options, "windowsSize") ??
  defaultWindowsSize

export const builtInWindowsSnapshot = (name: string): boolean =>
  sizes.some((size) => size.value === name)

export const windowsUnavailable = (
  limits: ReadonlyArray<DaytonaSandboxLimits>,
  region: string | undefined,
  snapshot: string
): string | undefined => {
  const windows = limits.filter((limit) => limit.sandboxClass === "windows")
  if (windows.length === 0) return undefined
  const regions = windows.filter((entry) => !region || entry.regionId === region)
  if (regions.length === 0) return "Choose a Daytona region that supports Windows."
  const size = sizes.find((entry) => entry.value === snapshot)
  if (!size) return undefined
  const fits = regions.some(
    (entry) =>
      (entry.maxCpu === undefined || entry.maxCpu >= size.cpu) &&
      (entry.maxMemoryGiB === undefined || entry.maxMemoryGiB >= size.memory) &&
      (entry.maxDiskGiB === undefined || entry.maxDiskGiB >= size.disk)
  )
  if (!fits) return "Choose a smaller Windows size or a different Daytona region."
  return undefined
}
