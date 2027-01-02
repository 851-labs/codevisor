import type { ManagedSession } from "./agent-runtime-core.js"
import type { CancelResult } from "./types.js"

export const STOP_PATIENCE_MS = 10_000
export const RESTART_PATIENCE_MS = 2_000

export interface StopOptions {
  readonly forRestart?: boolean
}

export const patienceFor = ({ forRestart }: StopOptions = {}): number =>
  forRestart === true ? RESTART_PATIENCE_MS : STOP_PATIENCE_MS

interface Ending<A> {
  readonly value?: A
  readonly byForce: boolean
}

export const endInTime = async <A>(
  session: ManagedSession,
  patienceMs: number,
  end: () => Promise<A>
): Promise<Ending<A>> => {
  const { kill } = session.handle
  let byForce = false
  const timer =
    kill === undefined
      ? undefined
      : setTimeout(() => {
          byForce = true
          kill()
        }, patienceMs)
  try {
    const value = await end()
    return { value, byForce }
  } catch (cause) {
    if (!byForce) throw cause
    return { byForce }
  } finally {
    clearTimeout(timer)
  }
}

export const stopResult = ({ value, byForce }: Ending<CancelResult>): CancelResult => {
  if (value !== undefined && (!byForce || value.runtimeState === "retire")) return value
  return { runtimeState: "retire" }
}

export const killAgentGroup = (child: {
  readonly pid?: number | undefined
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  readonly kill: (signal: NodeJS.Signals) => boolean
}): void => {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  try {
    process.kill(-child.pid, "SIGKILL")
  } catch {
    child.kill("SIGKILL")
  }
}
