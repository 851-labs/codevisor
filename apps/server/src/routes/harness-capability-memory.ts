import { AgentRuntimeError } from "@codevisor/agent-runtime"
import type { HarnessCapability } from "@codevisor/api"

type Inspect = () => Promise<HarnessCapability>

export interface CapabilityRequest {
  readonly harnessId: string
  readonly accountId: string | undefined
  readonly cwd: string
  readonly configSelections: Readonly<Record<string, string>> | undefined
}

export interface CapabilityMemory {
  readonly remember: (request: CapabilityRequest, capability: HarnessCapability) => void
  readonly recall: (request: CapabilityRequest) => HarnessCapability | undefined
  readonly share: (request: CapabilityRequest, inspect: Inspect) => Promise<HarnessCapability>
}

export const REMEMBERED_CAPABILITY_LIMIT = 64
export const TIMED_OUT_INSPECTION_REST_MS = 5 * 60_000

interface TimedOutInspection {
  readonly cause: unknown
  readonly restsUntil: number
}

export const makeCapabilityMemory = (now: () => number = Date.now): CapabilityMemory => {
  const remembered = new Map<string, HarnessCapability>()
  const running = new Map<string, Promise<HarnessCapability>>()
  const timedOut = new Map<string, TimedOutInspection>()

  const inspectOnce = async (key: string, inspect: Inspect): Promise<HarnessCapability> => {
    try {
      const capability = await inspect()
      timedOut.delete(key)
      return capability
    } catch (cause) {
      if (inspectionTimedOut(cause) && remembered.has(key)) {
        timedOut.set(key, { cause, restsUntil: now() + TIMED_OUT_INSPECTION_REST_MS })
      }
      throw cause
    } finally {
      running.delete(key)
    }
  }

  return {
    remember: (request, capability) => {
      const key = capabilityKey(request)
      remembered.delete(key)
      remembered.set(key, capability)
      for (const forgotten of forgetOldest(remembered)) timedOut.delete(forgotten)
    },
    recall: (request) => remembered.get(capabilityKey(request)),
    share: (request, inspect) => {
      const key = capabilityKey(request)
      const resting = timedOut.get(key)
      if (resting !== undefined && now() < resting.restsUntil) return Promise.reject(resting.cause)

      const current = running.get(key)
      if (current !== undefined) return current

      const started = inspectOnce(key, inspect)
      running.set(key, started)
      return started
    }
  }
}

export const inspectionTimedOut = (cause: unknown): boolean =>
  cause instanceof AgentRuntimeError && cause.timedOut === true

const forgetOldest = (remembered: Map<string, HarnessCapability>): ReadonlyArray<string> => {
  const forgotten = [...remembered.keys()].slice(0, -REMEMBERED_CAPABILITY_LIMIT)
  for (const key of forgotten) remembered.delete(key)
  return forgotten
}

const capabilityKey = ({ harnessId, accountId, cwd, configSelections }: CapabilityRequest) =>
  JSON.stringify([harnessId, accountId ?? null, cwd, sortedSelections(configSelections)])

const sortedSelections = (configSelections: CapabilityRequest["configSelections"]) =>
  Object.entries(configSelections ?? {}).toSorted(([left], [right]) => left.localeCompare(right))
