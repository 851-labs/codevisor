import type { RuntimeEvent } from "@codevisor/agent-runtime"

export interface TurnAnswers {
  readonly expect: (agentSessionId: string, answerKey: string) => () => void
  readonly keyFor: (event: RuntimeEvent) => string | undefined
}

interface Awaiting {
  readonly key: string
  started: boolean
  turnId: unknown
}

export const makeTurnAnswers = (): TurnAnswers => {
  const awaiting = new Map<string, Awaiting>()

  return {
    expect: (agentSessionId, key) => {
      const entry: Awaiting = { key, started: false, turnId: undefined }
      awaiting.set(agentSessionId, entry)
      return () => {
        if (awaiting.get(agentSessionId) === entry) awaiting.delete(agentSessionId)
      }
    },
    keyFor: (event) => {
      const entry = awaiting.get(event.subjectId)
      const turn = turnOf(event)
      if (entry === undefined || turn === undefined) return undefined

      if (turn.turnState === "started") {
        if (turn.initiatedBy === "agent") return undefined
        entry.started = true
        entry.turnId = turn.turnId
        return undefined
      }
      if (turn.turnState !== "ended" || !entry.started || turn.turnId !== entry.turnId) {
        return undefined
      }
      awaiting.delete(event.subjectId)
      return entry.key
    }
  }
}

const turnOf = (event: RuntimeEvent): Readonly<Record<string, unknown>> | undefined =>
  event.kind === "session.updated" &&
  typeof event.payload === "object" &&
  event.payload !== null &&
  "turnState" in event.payload
    ? event.payload
    : undefined
