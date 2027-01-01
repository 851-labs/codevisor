import type { CancelTimeout, CloudSocket } from "./machine-socket.js"

type Schedule = (callback: () => void, delayMs: number) => CancelTimeout

export interface RelayProgress {
  readonly queued: number
  readonly received: number
  readonly generation?: number
  readonly suspended?: boolean
}

export const relayRecoveryMs = 60_000
const lateMs = 1000

export const socketProgress = (socket: CloudSocket): RelayProgress => ({
  queued: socket.bufferedAmount ?? 0,
  received: socket.bytesRead ?? 0
})

export const relayDeadline =
  (schedule: Schedule, progress: () => RelayProgress, report?: (line: string) => void): Schedule =>
  (expire, interval) => {
    let previous = progress()
    let due = performance.now() + interval
    const limit = due + relayRecoveryMs
    let cancel: CancelTimeout
    let first = true
    const check = (): void => {
      const now = performance.now()
      const current = progress()
      const late = Math.round(now - due)
      const blocked = interrupted(previous, current, first, late)
      if (!blocked || now >= limit) return expire()

      report?.(
        `relay deadline deferred (late=${late}ms queued=${current.queued}B received=${current.received - previous.received}B)`
      )
      previous = current
      first = false
      const delay = Math.min(interval, limit - now)
      due = now + delay
      cancel = schedule(check, delay)
    }
    cancel = schedule(check, interval)
    return () => cancel()
  }

const interrupted = (
  before: RelayProgress,
  after: RelayProgress,
  first: boolean,
  late: number
): boolean => {
  if (after.suspended || before.suspended || after.generation !== before.generation) return true
  if (late >= lateMs || after.received > before.received) return true
  if (first && after.queued > 0) return true
  return before.queued > after.queued
}
