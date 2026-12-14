export const slowDatabaseCallMs = 100
export const slowDatabaseCallReportEveryMs = 60_000

export const timedDatabaseCall = <A>(operation: string, run: () => A): A => {
  const started = performance.now()
  try {
    return run()
  } finally {
    reportIfSlow(operation, started, performance.now())
  }
}

const reportIfSlow = (operation: string, started: number, ended: number): void => {
  const elapsed = ended - started
  if (elapsed < slowDatabaseCallMs) return
  if (reportedRecently(operation, ended)) return

  lastReports.set(operation, ended)
  console.warn(`Slow database call: ${operation} took ${Math.round(elapsed)} ms`)
}

const reportedRecently = (operation: string, now: number): boolean => {
  const last = lastReports.get(operation)
  return last !== undefined && now - last < slowDatabaseCallReportEveryMs
}

const lastReports = new Map<string, number>()
