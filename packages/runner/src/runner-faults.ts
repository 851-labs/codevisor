import type { HostedRunner } from "./runner-host.js"

const FAULT_BUDGET = 20
const FAULT_WINDOW_MS = 60_000

export const reportFaults = (
  served: Pick<HostedRunner, "fault">,
  exit: (code: number) => void
): void => {
  let recent: number[] = []
  process.on("unhandledRejection", (reason) => {
    report(served, "unhandledRejection", reason)
  })
  process.on("uncaughtException", (error, origin) => {
    report(served, origin, error)
    const now = performance.now()
    recent = [...recent.filter((at) => now - at < FAULT_WINDOW_MS), now]
    if (recent.length > FAULT_BUDGET) exit(1)
  })
}

const report = (served: Pick<HostedRunner, "fault">, origin: string, cause: unknown): void => {
  const error = cause instanceof Error ? cause : new Error(String(cause))
  console.error(`[runner] ${origin} (runner kept running): ${error.stack ?? error.message}`)
  served.fault({
    origin,
    message: error.message,
    ...(error.stack === undefined ? {} : { stack: error.stack })
  })
}
