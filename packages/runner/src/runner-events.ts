import type { RuntimeEventSink } from "@codevisor/agent-runtime"

import type { BacklogMark } from "./event-inbox.js"
import type { EventJournal } from "./event-journal.js"
import type { RunnerMessage } from "./protocol.js"
import { makeTurnAnswers } from "./turn-answers.js"

export interface EventDelivery {
  readonly backlog: () => BacklogMark
  readonly sinkFor: (route: string) => RuntimeEventSink
  readonly answering: (agentSessionId: string, answerKey: string) => () => void
  readonly attach: (send: (message: RunnerMessage) => void) => EventSender
}

export interface EventSender {
  readonly confirm: (journal: string, seq: number) => void
  readonly afterEarlierEvents: (send: () => void) => void
  readonly resend: () => void
  readonly detach: () => void
}

export const WINDOW_EVENTS = 1024
const READ_BATCH = 256

export const makeEventDelivery = (journal: EventJournal): EventDelivery => {
  let current: { readonly pump: () => void } | undefined
  const answers = makeTurnAnswers()
  journal.onDurable(() => current?.pump())

  return {
    backlog: () => ({
      journal: journal.id,
      confirmed: journal.confirmed(),
      backlog: journal.appended()
    }),
    sinkFor: (route) => (event) => journal.accept(route, event, answers.keyFor(event)),
    answering: answers.expect,
    attach: (send) => {
      let sent = journal.confirmed()
      let attached = true
      const fenced: Array<{ readonly through: number; readonly send: () => void }> = []

      const releaseFenced = (): void => {
        while ((fenced[0]?.through ?? Number.POSITIVE_INFINITY) <= sent) fenced.shift()?.send()
      }

      const pump = (): void => {
        for (;;) {
          if (!attached) break
          const room = WINDOW_EVENTS - (sent - journal.confirmed())
          if (room <= 0) break
          const records = journal.read(sent, Math.min(room, READ_BATCH))
          if (records.length === 0) break
          for (const record of records) {
            send({ type: "event", journal: journal.id, ...record })
            sent = record.seq
          }
        }
        releaseFenced()
      }

      const sender = { pump }
      current = sender
      queueMicrotask(pump)
      return {
        confirm: (id, seq) => {
          if (id !== journal.id) return
          journal.confirm(seq)
          pump()
        },
        afterEarlierEvents: (deliver) => {
          if (!attached) return
          const through = journal.appended()
          if (through <= sent) deliver()
          else fenced.push({ through, send: deliver })
        },
        resend: () => {
          sent = journal.confirmed()
          pump()
        },
        detach: () => {
          attached = false
          fenced.length = 0
          if (current === sender) current = undefined
        }
      }
    }
  }
}
