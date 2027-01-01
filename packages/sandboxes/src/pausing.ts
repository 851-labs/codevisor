import { choiceField, stringValue, type SandboxField, type SandboxFieldValues } from "./fields.js"
import type { CreateSpec } from "./provider.js"

export const PAUSE_AFTER_KEY = "pauseAfter"
export const NEVER_PAUSE = "never"

export interface PausedMachine {
  readonly providerMachineId: string
  readonly snapshot?: string
}

export interface WokenMachine {
  readonly providerMachineId: string
  readonly expiresAt?: string
}

export type PausedProcesses = "kept" | "stopped"

export interface SandboxPausing {
  readonly refusal?: string
  readonly processes: PausedProcesses
  readonly pause: (providerMachineId: string) => Promise<PausedMachine>
  readonly wake: (
    paused: PausedMachine,
    spec: CreateSpec,
    options: SandboxFieldValues,
    reason?: "user" | "cleanup"
  ) => Promise<WokenMachine>
  readonly keepAlive?: (providerMachineId: string, untilMs: number) => Promise<string | undefined>
  readonly clearAutoStop?: (providerMachineId: string, previous: string) => Promise<void>
  readonly discard?: (snapshot: string) => Promise<void>
}

const defaultPauseAfter = "30"
const pauseAfterChoices = [
  { value: "15", label: "After 15 min" },
  { value: "30", label: "After 30 min" },
  { value: "60", label: "After 1 hr" },
  { value: "240", label: "After 4 hr" }
]
const neverChoice = { value: NEVER_PAUSE, label: "Never" }
const millisecondsPerMinute = 60 * 1000

export const pauseChoices = (never: boolean) =>
  never ? [...pauseAfterChoices, neverChoice] : pauseAfterChoices

export const pauseAfterField = (offers: { readonly never: boolean }): SandboxField =>
  choiceField(PAUSE_AFTER_KEY, "Pause when idle", pauseChoices(offers.never), {
    default: defaultPauseAfter,
    section: "lifecycle"
  })

export const pauseAfterMs = (options: SandboxFieldValues): number | undefined => {
  const value = stringValue(options, PAUSE_AFTER_KEY)
  if (value === NEVER_PAUSE || value === "") return undefined

  return Number(value) * millisecondsPerMinute
}
