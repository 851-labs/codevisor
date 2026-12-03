import { createHash } from "node:crypto"
import { resolveTxt } from "node:dns/promises"

export const FLY_REPLAY_HEADER = "fly-replay"
export const FLY_REPLAY_SOURCE_HEADER = "fly-replay-src"
const INSTANCES_TTL_MS = 30_000

export interface Affinity {
  readonly owner: (key: string) => Promise<string | undefined>
}

export interface FlyAffinityOptions {
  readonly app: string
  readonly machineId: string
  readonly resolve?: (hostname: string) => Promise<ReadonlyArray<ReadonlyArray<string>>>
  readonly now?: () => number
}

export const flyAffinity = (options: FlyAffinityOptions): Affinity => {
  const resolve = options.resolve ?? resolveTxt
  const now = options.now ?? Date.now
  let cached: { readonly at: number; readonly instances: ReadonlyArray<string> } | undefined

  const instances = async (): Promise<ReadonlyArray<string>> => {
    if (cached !== undefined && now() - cached.at < INSTANCES_TTL_MS) return cached.instances
    const records = await resolve(`vms.${options.app}.internal`).catch(() => [])
    const listed = records
      .map((chunks) => chunks.join(""))
      .join(",")
      .split(",")
      .map((entry) => entry.trim().split(/\s+/)[0] ?? "")
      .filter((id) => id !== "")
    cached = { at: now(), instances: [...new Set([...listed, options.machineId])] }
    return cached.instances
  }

  return {
    owner: async (key) => {
      const owner = rendezvousOwner(key, await instances())
      return owner === options.machineId ? undefined : owner
    }
  }
}

export const rendezvousOwner = (key: string, instances: ReadonlyArray<string>): string => {
  let best = ""
  let bestWeight = ""
  for (const instance of instances) {
    const weight = createHash("sha256").update(`${key}\n${instance}`).digest("hex")
    if (weight > bestWeight) {
      best = instance
      bestWeight = weight
    }
  }
  return best
}
