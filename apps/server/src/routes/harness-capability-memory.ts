import { AgentRuntimeError, type HarnessFingerprint } from "@codevisor/agent-runtime"
import type { HarnessCapability } from "@codevisor/api"

export type CapabilityFreshness = "known" | "recent" | "now"

export interface CapabilityRequest {
  readonly harnessId: string
  readonly accountId: string | undefined
  readonly project: string
  readonly configSelections: Readonly<Record<string, string>> | undefined
}

export interface CapabilityCheck {
  readonly request: CapabilityRequest
  readonly program: string
  readonly freshness: CapabilityFreshness
  readonly inspect: () => Promise<HarnessCapability>
  readonly fingerprint: () => Promise<HarnessFingerprint>
}

export interface CapabilityMemory {
  readonly check: (check: CapabilityCheck) => Promise<HarnessCapability>
  readonly forget: (harnessId: string) => void
}

export const REMEMBERED_CAPABILITY_LIMIT = 256
export const CAPABILITY_REST_MS = 5 * 60_000

interface Failure {
  readonly cause: unknown
  readonly at: number
}

interface Remembered {
  readonly harnessId: string
  readonly owner: string | undefined
  readonly program: string
  readonly capability: HarnessCapability | undefined
  readonly checkedAt: number
  readonly failure: Failure | undefined
}

interface Running {
  readonly program: string
  readonly answer: Promise<HarnessCapability>
}

type Settled = { readonly answer: Promise<HarnessCapability> }

export const makeCapabilityMemory = (now: () => number = Date.now): CapabilityMemory => {
  const entries = new Map<string, Remembered>()
  const running = new Map<string, Running>()

  const remember = (key: string, entry: Remembered): void => {
    entries.delete(key)
    entries.set(key, entry)
    for (const oldest of [...entries.keys()].slice(0, -REMEMBERED_CAPABILITY_LIMIT)) {
      entries.delete(oldest)
    }
  }

  const fromAnotherProject = ({ request, program, freshness }: CapabilityCheck) => {
    if (freshness !== "known" || request.configSelections !== undefined) return undefined
    const owner = ownerOf(request)
    const known = [...entries.values()].findLast(
      (entry) => entry.owner === owner && entry.program === program && entry.capability
    )
    if (known?.capability === undefined) return undefined
    const { skills: _skills, ...capability } = known.capability
    return { answer: Promise.resolve(capability) }
  }

  const settled = (key: string, check: CapabilityCheck): Settled | undefined => {
    const entry = entries.get(key)
    if (entry === undefined) return fromAnotherProject(check)
    if (entry.program !== check.program || check.freshness === "now") return undefined
    const { capability, failure } = entry
    if (check.freshness === "known" && capability !== undefined) {
      return { answer: Promise.resolve(capability) }
    }
    if (failure === undefined) {
      const isRecent = now() - entry.checkedAt < CAPABILITY_REST_MS
      if (capability === undefined || !isRecent) return undefined
      return { answer: Promise.resolve(capability) }
    }
    const rests = now() - failure.at < CAPABILITY_REST_MS
    const showsModels = capability !== undefined && inspectionTimedOut(failure.cause)
    if (!rests || (check.freshness !== "known" && !showsModels)) return undefined
    return {
      answer: Promise.reject(new InspectionFailure(failure.cause, capability))
    }
  }

  const start = async (
    key: string,
    check: CapabilityCheck,
    isCurrent: () => boolean
  ): Promise<HarnessCapability> => {
    const { harnessId } = check.request
    const owner = check.request.configSelections === undefined ? ownerOf(check.request) : undefined
    const earlier = entries.get(key)?.capability
    try {
      const capability = await check.inspect()
      const { program } = await check.fingerprint()
      if (isCurrent()) {
        const entry = { harnessId, owner, program, capability }
        remember(key, { ...entry, checkedAt: now(), failure: undefined })
      }
      return capability
    } catch (cause) {
      const capability = inspectionTimedOut(cause) ? earlier : undefined
      if (isCurrent()) {
        const failure = { cause, at: now() }
        const program = check.program
        remember(key, { harnessId, owner, program, capability, checkedAt: now(), failure })
      }
      throw new InspectionFailure(cause, capability)
    }
  }

  return {
    check: (check) => {
      const key = capabilityKey(check.request)
      const known = settled(key, check)
      if (known !== undefined) return known.answer

      const current = running.get(key)
      if (current?.program === check.program) return current.answer

      const isCurrent = () => running.get(key) === started
      const answer = Promise.resolve()
        .then(() => start(key, check, isCurrent))
        .finally(() => {
          if (isCurrent()) running.delete(key)
        })
      const started: Running = { program: check.program, answer }
      running.set(key, started)
      return answer
    },
    forget: (harnessId) => {
      for (const [key, entry] of entries) if (entry.harnessId === harnessId) entries.delete(key)
      for (const key of running.keys()) if (harnessOf(key) === harnessId) running.delete(key)
    }
  }
}

export class InspectionFailure extends Error {
  constructor(
    override readonly cause: unknown,
    readonly lastKnown: HarnessCapability | undefined
  ) {
    super("Harness inspection failed")
  }
}

const inspectionTimedOut = (cause: unknown): boolean =>
  cause instanceof AgentRuntimeError && cause.timedOut === true

const capabilityKey = ({ harnessId, accountId, project, configSelections }: CapabilityRequest) =>
  JSON.stringify([harnessId, accountId ?? null, project, sortedSelections(configSelections)])

const ownerOf = ({ harnessId, accountId }: CapabilityRequest) =>
  JSON.stringify([harnessId, accountId ?? null])

const harnessOf = (key: string): unknown => JSON.parse(key)[0]

const sortedSelections = (configSelections: CapabilityRequest["configSelections"]) =>
  Object.entries(configSelections ?? {}).toSorted(([left], [right]) => left.localeCompare(right))
