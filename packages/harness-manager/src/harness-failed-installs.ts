import type { CodevisorDatabaseService } from "@codevisor/db"

import { run } from "./harness-lifecycle-support.js"
import { isRecord, parseJsonRecord } from "./json-values.js"

export const FAILED_INSTALLS_SETTING = "failed-installs"

const MINUTE_MS = 60_000
const OFFLINE_WAITS_MS = [5, 15, 60, 180, 360].map((minutes) => minutes * MINUTE_MS)

export interface FailedInstall {
  readonly error: string
  readonly newestVersion?: string
  readonly offline?: { readonly tries: number; readonly retryAt: number }
}

export interface FailedInstalls {
  readonly loaded: Promise<ReadonlyMap<string, FailedInstall>>
  readonly record: (harnessId: string, error: string) => void
  readonly forget: (harnessId: string) => void
  readonly release: (harnessId: string) => void
  readonly waits: (harnessId: string) => Promise<boolean>
  readonly noticeVersion: (harnessId: string, version: string | undefined) => "same" | "newer"
  readonly onDue: (listener: (harnessId: string) => void) => () => void
}

export const makeFailedInstalls = (options: {
  readonly db: CodevisorDatabaseService
  readonly now: () => number
  readonly isNewer: (candidate: string, than: string) => boolean
}): FailedInstalls => {
  const { db, isNewer, now } = options
  const failures = new Map<string, FailedInstall>()
  const settledHere = new Set<string>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const listeners = new Set<(harnessId: string) => void>()

  const save = (): void => {
    void loaded
      .then(() =>
        run(
          db.setMachineSetting(
            FAILED_INSTALLS_SETTING,
            failures.size === 0 ? undefined : JSON.stringify(Object.fromEntries(failures))
          )
        )
      )
      .catch(() => undefined)
  }

  const tellDue = (harnessId: string): void => {
    for (const listener of listeners) listener(harnessId)
  }

  const stopWaiting = (harnessId: string): void => {
    clearTimeout(timers.get(harnessId))
    timers.delete(harnessId)
  }

  const waitForConnection = (harnessId: string, failure: FailedInstall): void => {
    stopWaiting(harnessId)
    if (failure.offline === undefined) return
    const timer = setTimeout(
      () => {
        timers.delete(harnessId)
        tellDue(harnessId)
      },
      Math.max(0, failure.offline.retryAt - now())
    )
    timer.unref()
    timers.set(harnessId, timer)
  }

  const load = async (): Promise<ReadonlyMap<string, FailedInstall>> => {
    const saved = await run(db.getMachineSetting(FAILED_INSTALLS_SETTING)).catch(() => undefined)
    for (const [harnessId, failure] of readFailures(saved)) {
      if (settledHere.has(harnessId)) continue
      failures.set(harnessId, failure)
      waitForConnection(harnessId, failure)
    }
    return failures
  }
  const loaded = load()

  const record = (harnessId: string, error: string): void => {
    settledHere.add(harnessId)
    const before = failures.get(harnessId)
    const failure: FailedInstall = {
      error,
      ...(lacksConnection(error) ? { offline: nextTry(before?.offline?.tries ?? 0, now()) } : {})
    }
    failures.set(harnessId, failure)
    waitForConnection(harnessId, failure)
    save()
  }

  const forget = (harnessId: string): void => {
    settledHere.add(harnessId)
    stopWaiting(harnessId)
    failures.delete(harnessId)
    save()
  }

  const waits = async (harnessId: string): Promise<boolean> => {
    await loaded
    const failure = failures.get(harnessId)
    if (failure === undefined) return false
    return failure.offline === undefined || failure.offline.retryAt > now()
  }

  const noticeVersion = (harnessId: string, version: string | undefined): "same" | "newer" => {
    const failure = failures.get(harnessId)
    if (failure === undefined || version === undefined) return "same"
    if (failure.newestVersion !== undefined) {
      return isNewer(version, failure.newestVersion) ? "newer" : "same"
    }
    failures.set(harnessId, { ...failure, newestVersion: version })
    save()
    return "same"
  }

  return {
    forget,
    loaded,
    noticeVersion,
    onDue: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    record,
    release: (harnessId) => {
      forget(harnessId)
      tellDue(harnessId)
    },
    waits
  }
}

const nextTry = (tries: number, at: number): NonNullable<FailedInstall["offline"]> => ({
  retryAt: at + OFFLINE_WAITS_MS[Math.min(tries, OFFLINE_WAITS_MS.length - 1)]!,
  tries: tries + 1
})

const NO_CONNECTION = new RegExp(
  [
    String.raw`curl: \((5|6|7|18|28|35|52|55|56)\)`,
    String.raw`could ?n[o']t (resolve|connect|reach)`,
    "could not (resolve|connect|reach)",
    "failed to (connect|lookup address)",
    "unable to (resolve|connect to the remote server|access 'https?:)",
    "remote name could not be resolved",
    "no such host is known",
    "temporary failure in name resolution",
    "network is (unreachable|down)",
    "underlying connection was closed",
    String.raw`\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b`,
    "dns error",
    "error sending request"
  ].join("|"),
  "i"
)

const lacksConnection = (error: string): boolean => NO_CONNECTION.test(error)

const readFailures = (saved: string | undefined): ReadonlyArray<[string, FailedInstall]> => {
  if (saved === undefined) return []
  let parsed: Record<string, unknown>
  try {
    parsed = parseJsonRecord(saved)
  } catch {
    return []
  }
  return Object.entries(parsed).flatMap(([harnessId, value]): Array<[string, FailedInstall]> => {
    const failure = readFailure(value)
    return failure === undefined ? [] : [[harnessId, failure]]
  })
}

const readFailure = (value: unknown): FailedInstall | undefined => {
  if (!isRecord(value)) return undefined
  const { error, newestVersion, offline } = value
  if (typeof error !== "string") return undefined
  const waiting = readOffline(offline)
  return {
    error,
    ...(typeof newestVersion === "string" ? { newestVersion } : {}),
    ...(waiting === undefined ? {} : { offline: waiting })
  }
}

const readOffline = (value: unknown): FailedInstall["offline"] | undefined => {
  if (!isRecord(value)) return undefined
  const { retryAt, tries } = value
  return typeof retryAt === "number" && typeof tries === "number" ? { retryAt, tries } : undefined
}
