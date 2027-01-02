import { Option, Schema } from "effect"

import { readJsonStateFile, removeJsonStateFile, writeJsonStateFile } from "./json-state-file.js"

export interface SandboxPause {
  readonly from: string
  readonly to: string
}

export interface SandboxPauses {
  readonly begin: () => void
  readonly abandon: () => void
  readonly isBeginning: () => boolean
  readonly during: (pausedAt: string) => SandboxPause | undefined
  readonly untold: (chat: {
    readonly id: string
    readonly createdAt: string
  }) => SandboxPause | undefined
  readonly tell: (chatId: string) => void
}

const PauseState = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("beginning"), from: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("over"),
    from: Schema.String,
    to: Schema.String,
    told: Schema.Array(Schema.String)
  })
])
type PauseState = typeof PauseState.Type

const decodePause = Schema.decodeUnknownOption(PauseState)

export const makeSandboxPauses = (
  path: string | undefined,
  now: () => Date = () => new Date()
): SandboxPauses => {
  let state = path === undefined ? undefined : ended(readPause(path), now())

  const save = (next: PauseState | undefined): void => {
    state = next
    if (path === undefined) return
    if (next === undefined) removeJsonStateFile(path)
    else writeJsonStateFile(path, next)
  }
  if (state !== undefined) save(state)

  const over = () => (state?.kind === "over" ? state : undefined)

  return {
    begin: () => save({ kind: "beginning", from: now().toISOString() }),
    abandon: () => {
      if (state?.kind === "beginning") save(undefined)
    },
    isBeginning: () => state?.kind === "beginning",
    during: (pausedAt) => {
      const pause = over()
      if (pause === undefined || pausedAt < pause.from || pausedAt > pause.to) return undefined
      return { from: pause.from, to: pause.to }
    },
    untold: ({ id, createdAt }) => {
      const pause = over()
      if (pause === undefined || createdAt > pause.from || pause.told.includes(id)) return undefined
      return { from: pause.from, to: pause.to }
    },
    tell: (chatId) => {
      const pause = over()
      if (pause === undefined || pause.told.includes(chatId)) return
      save({ ...pause, told: [...pause.told, chatId] })
    }
  }
}

const readPause = (path: string): PauseState | undefined =>
  Option.getOrUndefined(decodePause(readJsonStateFile(path)))

const ended = (found: PauseState | undefined, now: Date): PauseState | undefined => {
  if (found?.kind !== "beginning") return found
  return { kind: "over", from: found.from, to: now.toISOString(), told: [] }
}
