import { mergeTextChunks } from "@codevisor/chat-store"

import type { EventJournal } from "../event-journal.js"
import type { JournaledEvent } from "../journal-records.js"

export interface UploadBatch {
  readonly journal: string
  readonly after: number
  readonly events: ReadonlyArray<{
    readonly seq: number
    readonly kind: string
    readonly payload: unknown
  }>
}

export type UploadAnswer =
  | { readonly kind: "committed"; readonly through: number }
  | { readonly kind: "resend"; readonly after: number }

export type PostChatBatch = (chatId: string, batch: UploadBatch) => Promise<UploadAnswer>

export interface ChatUploadsOptions {
  readonly journal: EventJournal
  readonly post: PostChatBatch
  readonly log: (line: string) => void
  readonly windowMs?: number
  readonly retryMs?: (attempt: number) => number
  readonly maxBatchEvents?: number
  readonly maxBatchBytes?: number
  readonly maxOutstanding?: number
  readonly schedule?: (task: () => void, delayMs: number) => () => void
}

export interface ChatUploads {
  readonly outstanding: () => number
  readonly uploaded: () => Promise<void>
  readonly close: () => void
}

interface ChatQueue {
  readonly chatId: string
  after: number
  readonly waiting: Array<JournaledEvent>
  sending: boolean
  inFlight: ReadonlyArray<JournaledEvent> | undefined
  timer: (() => void) | undefined
  attempt: number
}

const READ_BATCH = 256

const defaultRetryMs = (attempt: number): number =>
  Math.min(30_000, 250 * 2 ** Math.min(attempt, 7)) * (0.5 + Math.random() / 2)

const defaultSchedule = (task: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(task, delayMs)
  return () => clearTimeout(timer)
}

const batchOf = (
  queue: ChatQueue,
  maxEvents: number,
  maxBytes: number
): ReadonlyArray<JournaledEvent> => {
  const picked: Array<JournaledEvent> = []
  let bytes = 0
  for (const record of queue.waiting) {
    const size = JSON.stringify(record.event.payload).length
    if (picked.length > 0 && (picked.length >= maxEvents || bytes + size > maxBytes)) break
    picked.push(record)
    bytes += size
  }
  return picked
}

export const uploadChatEvents = (options: ChatUploadsOptions): ChatUploads => {
  const { journal, post, log } = options
  const windowMs = options.windowMs ?? 200
  const retryMs = options.retryMs ?? defaultRetryMs
  const maxEvents = options.maxBatchEvents ?? 500
  const maxBytes = options.maxBatchBytes ?? 4 * 1024 * 1024
  const maxOutstanding = options.maxOutstanding ?? 4096
  const schedule = options.schedule ?? defaultSchedule
  const chats = new Map<string, ChatQueue>()
  const pending = new Map<number, boolean>()
  const idleWaiters: Array<() => void> = []
  let read = journal.confirmed()
  let closed = false
  const caughtUp = () => pending.size === 0 && journal.appended() <= journal.confirmed()

  const queueFor = (chatId: string): ChatQueue => {
    let queue = chats.get(chatId)
    if (queue === undefined) {
      queue = {
        chatId,
        after: 0,
        waiting: [],
        sending: false,
        inFlight: undefined,
        timer: undefined,
        attempt: 0
      }
      chats.set(chatId, queue)
    }
    return queue
  }

  const confirmCommitted = (): void => {
    let through: number | undefined
    for (const [seq, committed] of pending) {
      if (!committed) break
      through = seq
      pending.delete(seq)
    }
    if (through !== undefined) journal.confirm(through)
    pump()
    if (caughtUp()) for (const resolve of idleWaiters.splice(0)) resolve()
  }

  const arm = (queue: ChatQueue, delayMs: number): void => {
    if (closed || queue.sending || queue.timer !== undefined || queue.waiting.length === 0) return
    queue.timer = schedule(() => {
      queue.timer = undefined
      void send(queue)
    }, delayMs)
  }

  const send = async (queue: ChatQueue): Promise<void> => {
    if (closed || queue.sending || queue.waiting.length === 0) return
    queue.sending = true
    const records = queue.inFlight ?? batchOf(queue, maxEvents, maxBytes)
    queue.inFlight = records
    const batch: UploadBatch = {
      journal: journal.id,
      after: queue.after,
      events: mergeTextChunks(
        records.map((record) => ({
          seq: record.seq,
          kind: record.event.kind,
          payload: record.event.payload
        }))
      )
    }
    try {
      const answer = await post(queue.chatId, batch)
      queue.attempt = 0
      queue.inFlight = undefined
      if (answer.kind === "resend") {
        resendFrom(queue, answer.after)
      } else {
        committed(queue, Math.max(answer.through, records.at(-1)?.seq ?? 0))
      }
    } catch (cause) {
      queue.attempt += 1
      log(
        `Uploading chat ${queue.chatId} failed (try ${String(queue.attempt)}): ${messageOf(cause)}`
      )
      queue.sending = false
      arm(queue, retryMs(queue.attempt))
      return
    }
    queue.sending = false
    arm(queue, queue.waiting.length > 0 ? 0 : windowMs)
  }

  const committed = (queue: ChatQueue, through: number): void => {
    queue.after = Math.max(queue.after, through)
    while ((queue.waiting[0]?.seq ?? Number.POSITIVE_INFINITY) <= through) {
      const record = queue.waiting.shift()
      if (record !== undefined) pending.set(record.seq, true)
    }
    confirmCommitted()
  }

  const resendFrom = (queue: ChatQueue, after: number): void => {
    log(`The cloud has chat ${queue.chatId} through ${String(after)}; sending again from there`)
    queue.after = after
    const known = new Set(queue.waiting.map((record) => record.seq))
    const again: Array<JournaledEvent> = []
    for (let from = after; ;) {
      const records = journal.read(from, READ_BATCH)
      if (records.length === 0) break
      for (const record of records) {
        if (record.seq > read) break
        if (record.route === queue.chatId && !known.has(record.seq)) again.push(record)
      }
      const last = records.at(-1)!.seq
      if (last >= read) break
      from = last
    }
    queue.waiting.unshift(...again)
    queue.waiting.sort((left, right) => left.seq - right.seq)
  }

  const pump = (): void => {
    if (closed) return
    for (;;) {
      const room = maxOutstanding - (read - journal.confirmed())
      if (room <= 0) return
      const records = journal.read(read, Math.min(room, READ_BATCH))
      if (records.length === 0) return
      for (const record of records) {
        read = record.seq
        pending.set(record.seq, false)
        const queue = queueFor(record.route)
        queue.waiting.push(record)
        arm(queue, windowMs)
      }
    }
  }

  journal.onDurable(pump)
  queueMicrotask(pump)

  return {
    outstanding: () => pending.size,
    uploaded: () =>
      caughtUp() ? Promise.resolve() : new Promise((resolve) => idleWaiters.push(resolve)),
    close: () => {
      closed = true
      for (const queue of chats.values()) queue.timer?.()
    }
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
