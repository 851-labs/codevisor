import { setTimeout as sleep } from "node:timers/promises"

import type { JournaledEvent } from "./journal-records.js"
import type { LateChat, LateEventFiles } from "./late-event-files.js"

export type SaveOutcome = "saved" | "failed" | "gone"

export interface LateEvents {
  readonly holds: (chat: LateChat) => boolean
  readonly keep: (chat: LateChat, record: JournaledEvent) => void
  readonly resume: () => void
}

export interface LateEventsOptions {
  readonly files: LateEventFiles
  readonly save: (chat: LateChat, record: JournaledEvent) => Promise<SaveOutcome>
  readonly onFull: (route: string) => void
  readonly onSaved: (route: string) => void
  readonly retryDelayMs?: ((failures: number) => number) | undefined
}

export const makeLateEvents = ({
  files,
  save,
  onFull,
  onSaved,
  retryDelayMs = usualRetryDelayMs
}: LateEventsOptions): LateEvents => {
  const held = new Map<string, HeldChat>()

  const saveInOrder = async (chat: LateChat, state: HeldChat): Promise<SaveOutcome> => {
    for (const record of files.read(chat)) {
      if (record.seq <= state.saved) continue
      const outcome = await save(chat, record)
      if (outcome !== "saved") return outcome
      state.saved = record.seq
      state.failures = 0
    }
    return "saved"
  }

  const release = (chat: LateChat): void => {
    files.remove(chat)
    held.delete(keyOf(chat))
  }

  const saveUntilDone = async (chat: LateChat, state: HeldChat): Promise<void> => {
    for (;;) {
      if (state.failures > 0) {
        await sleep(retryDelayMs(state.failures), undefined, { ref: false })
      }
      const outcome = await saveInOrder(chat, state).catch((): SaveOutcome => "failed")
      if (outcome === "gone") return release(chat)
      if (outcome === "failed") state.failures += 1
      else if (state.saved >= state.kept) {
        release(chat)
        return onSaved(chat.route)
      }
    }
  }

  const hold = (chat: LateChat, kept: number, failures: number): void => {
    const state = { saved: 0, kept, failures, isFull: false }
    held.set(keyOf(chat), state)
    void saveUntilDone(chat, state)
  }

  return {
    holds: (chat) => held.has(keyOf(chat)),
    keep: (chat, record) => {
      const state = held.get(keyOf(chat))
      if (state !== undefined && record.seq <= state.kept) return
      if (files.append(chat, record) === "full") {
        if (state?.isFull === false) onFull(chat.route)
        if (state !== undefined) state.isFull = true
        return
      }
      if (state === undefined) hold(chat, record.seq, 1)
      else state.kept = record.seq
    },
    resume: () => {
      for (const chat of files.chats()) {
        const last = files.read(chat).at(-1)
        if (last === undefined) files.remove(chat)
        else hold(chat, last.seq, 0)
      }
    }
  }
}

interface HeldChat {
  saved: number
  kept: number
  failures: number
  isFull: boolean
}

const keyOf = ({ journal, route }: LateChat): string => `${journal}\n${route}`

const LONGEST_DELAY_MS = 60_000

const usualRetryDelayMs = (failures: number): number =>
  Math.min(LONGEST_DELAY_MS, 1_000 * 2 ** Math.min(failures - 1, 6))
