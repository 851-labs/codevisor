import type { UploadClientOptions } from "./chat-upload-client.js"

const CHECK_INTERVAL_MS = 10_000
const FINAL_DELAY_MS = 500
const MAX_RETRY_MS = 60_000
const MAX_IDLE_RETRIES = 3
const REQUEST_TIMEOUT_MS = 120_000

type CheckpointState =
  | { kind: "idle" }
  | { kind: "scheduled"; timer: ReturnType<typeof setTimeout> }
  | { kind: "saving"; checkAgain: boolean }
  | { kind: "closed" }

interface CheckpointOptions {
  readonly version: () => Promise<string>
  readonly save: () => Promise<void>
  readonly log: (message: string) => void
}

export const workCheckpoints = ({ version, save, log }: CheckpointOptions) => {
  let state: CheckpointState = { kind: "idle" }
  let active = false
  let saved: string | undefined
  let failures = 0

  const schedule = (delay: number) => {
    if (state.kind === "closed" || state.kind === "saving") return
    if (state.kind === "scheduled") clearTimeout(state.timer)
    state = { kind: "scheduled", timer: setTimeout(() => void check(), delay) }
  }

  const check = async () => {
    state = { kind: "saving", checkAgain: false }
    try {
      const current = await version()
      if (current !== saved && !closed()) {
        await save()
        saved = current
      }
      failures = 0
    } catch (cause) {
      failures++
      log(
        `Could not checkpoint sandbox work: ${cause instanceof Error ? cause.message : String(cause)}`
      )
    }
    reschedule()
  }

  const closed = () => state.kind === "closed"

  const reschedule = () => {
    if (state.kind !== "saving") return
    const { checkAgain } = state
    state = { kind: "idle" }
    if (checkAgain) schedule(FINAL_DELAY_MS)
    else if (failures > 0 && (active || failures <= MAX_IDLE_RETRIES))
      schedule(Math.min(MAX_RETRY_MS, CHECK_INTERVAL_MS * 2 ** (failures - 1)))
    else if (active) schedule(CHECK_INTERVAL_MS)
  }

  return {
    activity: (running: boolean) => {
      active = running
      if (active) {
        if (state.kind === "idle") schedule(CHECK_INTERVAL_MS)
        return
      }
      if (state.kind === "saving") state.checkAgain = true
      else schedule(FINAL_DELAY_MS)
    },
    close: () => {
      if (state.kind === "scheduled") clearTimeout(state.timer)
      state = { kind: "closed" }
    }
  }
}

export const requestCheckpoint = async (
  cloud: Pick<UploadClientOptions, "api" | "apiKey" | "fetch">
) => {
  const response = await (cloud.fetch ?? fetch)(cloud.api() + "/api/machine/sandbox-checkpoint", {
    method: "POST",
    headers: { "x-api-key": cloud.apiKey },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(`Cloud refused the checkpoint (${String(response.status)})`)
}
