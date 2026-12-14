import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises"

import type { PromptResult, RuntimeEvent } from "@codevisor/agent-runtime"

import type { JournaledEvent } from "./journal-records.js"

export interface EventReceipts {
  readonly applied: (journal: string) => Promise<ReadonlyMap<string, number>>
  readonly record: (journal: string, route: string, seq: number) => void
}

export type SavingSink = (event: RuntimeEvent, saveReceipt: () => void) => Promise<void> | void

export interface EventDestinations {
  readonly sinkFor: (route: string) => SavingSink | undefined
  readonly receipts: EventReceipts
}

export interface InboxConnection {
  readonly receive: (record: JournaledEvent) => void
  readonly caughtUp: Promise<void>
  readonly close: () => void
}

export interface BacklogMark {
  readonly journal: string
  readonly confirmed: number
  readonly backlog: number
}

export interface EventInbox {
  readonly deliverTo: (destinations: EventDestinations) => void
  readonly open: (mark: BacklogMark, ack: (seq: number) => void) => InboxConnection
  readonly watchAnswer: (key: string) => void
  readonly answerFor: (key: string) => PromptResult | undefined
  readonly forgetAnswer: (key: string) => void
}

export const makeEventInbox = (log: (line: string) => void): EventInbox => {
  const installed = Promise.withResolvers<EventDestinations>()
  const appliedByJournal = new Map<string, Promise<Map<string, number>>>()
  const routeTails = new Map<string, Promise<void>>()
  const answers = new Map<string, PromptResult | undefined>()

  const appliedFor = (journal: string, receipts: EventReceipts): Promise<Map<string, number>> => {
    let applied = appliedByJournal.get(journal)
    if (applied === undefined) {
      applied = receipts.applied(journal).then((stored) => new Map(stored))
      appliedByJournal.set(journal, applied)
    }
    return applied
  }

  const applyOnce = async (journal: string, record: JournaledEvent): Promise<void> => {
    await nextTurn()
    const destinations = await installed.promise
    const applied = await appliedFor(journal, destinations.receipts)
    if (record.seq <= (applied.get(record.route) ?? 0)) return

    const saveReceipt = (): void => {
      destinations.receipts.record(journal, record.route, record.seq)
    }
    const saved = await saveWith(destinations.sinkFor(record.route), record.event, saveReceipt)
    applied.set(record.route, record.seq)
    if (record.answers !== undefined && answers.has(record.answers)) {
      answers.set(record.answers, { stopReason: stopReasonOf(record.event) })
    }
    if (saved) return
    await untilDone("Recording a runner event", saveReceipt)
  }

  const untilDone = async <A>(what: string, work: () => Promise<A> | A): Promise<A> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await work()
      } catch (cause) {
        if (attempt === 1 || attempt % RETRY_LOG_EVERY === 0) {
          log(`${what} failed (attempt ${String(attempt)}), retrying: ${messageOf(cause)}`)
        }
        await sleep(retryDelayMs(attempt))
      }
    }
  }

  const saveWith = async (
    sink: SavingSink | undefined,
    event: RuntimeEvent,
    saveReceipt: () => void
  ): Promise<boolean> => {
    if (sink === undefined) return false
    return untilDone("Saving a runner event", async () => {
      let receiptSaved = false
      await sink(event, () => {
        saveReceipt()
        receiptSaved = true
      })
      return receiptSaved
    })
  }

  const apply = (journal: string, record: JournaledEvent): Promise<void> => {
    const key = `${journal}\n${record.route}`
    const tail = (routeTails.get(key) ?? Promise.resolve()).then(() => applyOnce(journal, record))
    const settled = tail.catch(() => undefined)
    routeTails.set(key, settled)
    void settled.then(() => {
      if (routeTails.get(key) === settled) routeTails.delete(key)
    })
    return settled
  }

  return {
    deliverTo: installed.resolve,
    watchAnswer: (key) => {
      if (!answers.has(key)) answers.set(key, undefined)
    },
    answerFor: (key) => answers.get(key),
    forgetAnswer: (key) => {
      answers.delete(key)
    },
    open: ({ journal, confirmed, backlog }, ack) => {
      const outstanding: Array<{ readonly seq: number; done: boolean }> = []
      const caughtUp = Promise.withResolvers<void>()
      let open = true
      let acked = confirmed

      const settle = (): void => {
        let through: number | undefined
        while (outstanding[0]?.done === true) through = outstanding.shift()?.seq
        if (through === undefined) return

        acked = Math.max(acked, through)
        if (open) ack(acked)
        if (acked >= backlog) caughtUp.resolve()
      }

      if (backlog <= confirmed) caughtUp.resolve()
      return {
        receive: (record) => {
          const entry = { seq: record.seq, done: false }
          outstanding.push(entry)
          void apply(journal, record).then(() => {
            entry.done = true
            settle()
          })
        },
        caughtUp: caughtUp.promise,
        close: () => {
          open = false
          caughtUp.resolve()
        }
      }
    }
  }
}

const RETRY_LOG_EVERY = 10
const RETRY_MAX_DELAY_MS = 5_000

const retryDelayMs = (attempt: number): number =>
  Math.min(RETRY_MAX_DELAY_MS, 50 * 2 ** Math.min(attempt - 1, 10))

const stopReasonOf = (event: RuntimeEvent): string =>
  typeof event.payload === "object" &&
  event.payload !== null &&
  "stopReason" in event.payload &&
  typeof event.payload.stopReason === "string"
    ? event.payload.stopReason
    : "end_turn"

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
