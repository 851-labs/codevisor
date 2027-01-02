import { setTimeout as sleep } from "node:timers/promises"

import { ask } from "./asking.mjs"
import { isGitsProgress } from "./left-out.mjs"
import { address } from "./servers.mjs"

const QUIET_MS = 900
const STARTED_MS = 5_000
const PATIENCE_MS = 15_000

export const followEvents = async () => {
  const { body } = await ask("GET", "/v1/events/cursor")
  const stop = new AbortController()
  const { body: stream } = await fetch(`${address}/v1/events?since=${body.cursor}`, {
    signal: stop.signal
  })
  const heard = []
  let heardAt = Date.now()
  const reading = read(stream, (event) => {
    if (event.kind === "keepalive") return
    heard.push(event)
    heardAt = Date.now()
  })

  const untilHeard = async (words, from) => {
    const giveUpAt = Date.now() + PATIENCE_MS
    while (Date.now() < giveUpAt) {
      if (heard.slice(from).some((event) => JSON.stringify(event).includes(words))) return true
      await sleep(10)
    }
    return false
  }
  const untilQuiet = async (quietFor = QUIET_MS) => {
    const giveUpAt = Date.now() + PATIENCE_MS
    heardAt = Date.now()
    while (Date.now() - heardAt < quietFor && Date.now() < giveUpAt) await sleep(10)
  }

  return {
    untilStarted: () => untilQuiet(STARTED_MS),
    during: async (work, words) => {
      const from = heard.length
      const answer = await work()
      const isHeard = words === undefined || (await untilHeard(words, from))
      await untilQuiet()
      return { answer, isHeard, events: byKind(heard.slice(from)) }
    },
    close: async () => {
      stop.abort()
      await reading.catch(() => undefined)
    }
  }
}

const read = async (stream, keep) => {
  let rest = ""
  for await (const text of stream.pipeThrough(new TextDecoderStream())) {
    const parts = (rest + text).split("\n\n")
    rest = parts.pop()
    for (const part of parts) {
      const line = part.split("\n").find((one) => one.startsWith("data: "))
      if (line !== undefined) keep(JSON.parse(line.slice(6)))
    }
  }
}

const byKind = (events) => {
  const said = events
    .filter((event) => !isGitsProgress(event))
    .map(({ kind, subjectId, payload }) => ({ kind, subjectId, payload }))
  return Object.groupBy(said, ({ kind, payload }) =>
    payload?.namespace === undefined ? kind : `${kind} in ${payload.namespace}`
  )
}
