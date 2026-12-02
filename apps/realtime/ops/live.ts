import type { Infra, ProbeResult } from "./model.js"

export interface LiveWait {
  readonly what: string
  readonly check: () => Promise<boolean>
  readonly timeoutMs?: number
  readonly consecutive?: number
}

export const untilLive = async (
  infra: Pick<Infra, "now" | "sleep" | "log">,
  wait: LiveWait
): Promise<void> => {
  const deadline = infra.now() + (wait.timeoutMs ?? defaultTimeoutMs)
  const needed = wait.consecutive ?? defaultConsecutive
  let streak = 0
  while (infra.now() < deadline) {
    streak = (await wait.check().catch(() => false)) ? streak + 1 : 0
    if (streak >= needed) {
      infra.log(`live: ${wait.what}`)
      return
    }
    await infra.sleep(pollMs)
  }
  throw new Error(`Timed out waiting for ${wait.what}`)
}

export const servedByRealtime =
  (version: string) =>
  (result: ProbeResult): boolean =>
    result.status === 200 &&
    field(result.body, "service") === "realtime" &&
    field(result.body, "version") === version

export const servedByNodeCloud = (result: ProbeResult): boolean =>
  result.status === 200 &&
  field(result.body, "service") === "cloud" &&
  field(result.body, "runtime") === "node"

export const servedByCombinedWorker = (result: ProbeResult): boolean =>
  result.status === 200 &&
  field(result.body, "ok") === true &&
  field(result.body, "service") === undefined

export const field = (body: unknown, name: string): unknown =>
  typeof body === "object" && body !== null ? Reflect.get(body, name) : undefined

const defaultTimeoutMs = 120_000
const defaultConsecutive = 3
const pollMs = 1_000
