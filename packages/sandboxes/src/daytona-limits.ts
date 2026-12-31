import type { DaytonaCredentials, DaytonaSandboxLimits } from "./daytona.js"

const vcpusPerCore = 2
const mibPerGib = 1024

export const v2Limits = async (
  apiKey: string,
  organizationId: string
): Promise<DaytonaSandboxLimits> => {
  const url = process.env.DAYTONA_V2_API_URL ?? "https://api.daytona.com"
  const limits = await readJson(`${url}/orgs/${encodeURIComponent(organizationId)}/limits`, apiKey)
  const largest = fieldOf(limits, "sandbox_resources")
  return {
    sandboxClass: "container",
    ...limitOf("maxCpu", fieldOf(largest, "max_cores"), vcpusPerCore),
    ...limitOf("maxMemoryGiB", fieldOf(largest, "max_memory_mib"), 1 / mibPerGib),
    ...limitOf("maxDiskGiB", fieldOf(largest, "max_disk_mib"), 1 / mibPerGib)
  }
}

export const v0Limits = async ({
  apiKey,
  apiUrl
}: DaytonaCredentials): Promise<ReadonlyArray<DaytonaSandboxLimits>> => {
  const key = await readJson(`${apiUrl}/api-keys/current`, apiKey)
  const organizationId = fieldOf(key, "organizationId")
  if (typeof organizationId !== "string")
    throw new Error("Daytona didn't name this key's organization")

  const usage = await readJson(
    `${apiUrl}/organizations/${encodeURIComponent(organizationId)}/usage`,
    apiKey
  )
  const regions = fieldOf(usage, "regionUsage")
  return (Array.isArray(regions) ? regions : []).flatMap(regionLimits)
}

const regionLimits = (region: unknown): ReadonlyArray<DaytonaSandboxLimits> => {
  const regionId = fieldOf(region, "regionId")
  const sandboxClass = fieldOf(region, "sandboxClass") ?? "container"
  if (typeof regionId !== "string") return []
  if (sandboxClass !== "windows" && sandboxClass !== "container") return []

  return [
    {
      regionId,
      sandboxClass,
      ...limitOf("maxCpu", fieldOf(region, "maxCpuPerSandbox")),
      ...limitOf("maxMemoryGiB", fieldOf(region, "maxMemoryPerSandbox")),
      ...limitOf("maxDiskGiB", fieldOf(region, "maxDiskPerSandbox"))
    }
  ]
}

const limitOf = (
  key: keyof DaytonaSandboxLimits,
  limit: unknown,
  scale = 1
): Partial<DaytonaSandboxLimits> =>
  typeof limit === "number" && limit > 0 ? { [key]: Math.floor(limit * scale) } : {}

const readJson = async (url: string, apiKey: string): Promise<unknown> => {
  const response = await fetch(url, { headers: { authorization: `Bearer ${apiKey}` } })
  if (!response.ok) throw new Error(`Daytona answered ${url} with ${response.status}`)
  return response.json()
}

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
