import type {
  CreateSessionOptions,
  HarnessAccountContext,
  InspectionSteps,
  LoadedAgentSessionInfo,
  RuntimeEventSink
} from "@codevisor/agent-runtime"

import type { WireAccount, WireSessionOptions } from "./protocol.js"
import { wireAccount, wireSessionOptions } from "./wire.js"

export interface Holder {
  readonly account: (account: HarnessAccountContext | undefined) => WireAccount | undefined
  readonly sink: (sink: RuntimeEventSink) => number
  readonly sessionOptions: (
    options: CreateSessionOptions | undefined
  ) => WireSessionOptions | undefined
}

export interface Held {
  readonly accounts: ReadonlyArray<number>
  readonly sinks: ReadonlyArray<number>
  readonly steps: ReadonlyArray<number>
}

export interface RunnerRefs {
  readonly hold: () => { readonly holder: Holder; readonly held: () => Held }
  readonly account: (ref: number) => HarnessAccountContext | undefined
  readonly sink: (ref: number) => RuntimeEventSink | undefined
  readonly steps: (ref: number) => InspectionSteps | undefined
  readonly release: (held: Held) => void
  readonly adopt: (sessionId: string, held: Held) => void
  readonly keepLoaded: (sessions: ReadonlyArray<LoadedAgentSessionInfo>) => void
}

export const makeRunnerRefs = (): RunnerRefs => {
  let nextRef = 0
  const accounts = new Map<number, HarnessAccountContext>()
  const sinks = new Map<number, RuntimeEventSink>()
  const steps = new Map<number, InspectionSteps>()
  const sessions = new Map<string, Held>()

  const add = <Value>(registry: Map<number, Value>, value: Value, held: number[]): number => {
    nextRef += 1
    registry.set(nextRef, value)
    held.push(nextRef)
    return nextRef
  }

  const release = (held: Held): void => {
    for (const ref of held.accounts) accounts.delete(ref)
    for (const ref of held.sinks) sinks.delete(ref)
    for (const ref of held.steps) steps.delete(ref)
  }

  return {
    hold: () => {
      const held = { accounts: [] as number[], sinks: [] as number[], steps: [] as number[] }
      const holder: Holder = {
        account: (account) =>
          account === undefined
            ? undefined
            : wireAccount(account, add(accounts, account, held.accounts)),
        sink: (sink) => add(sinks, sink, held.sinks),
        sessionOptions: (options) => {
          if (options === undefined) return undefined

          const inspection = options.inspectionSteps
          const ref = inspection === undefined ? undefined : add(steps, inspection, held.steps)
          return wireSessionOptions(options, ref)
        }
      }
      return { holder, held: () => held }
    },
    account: (ref) => accounts.get(ref),
    sink: (ref) => sinks.get(ref),
    steps: (ref) => steps.get(ref),
    release,
    adopt: (sessionId, held) => {
      release({ accounts: [], sinks: [], steps: held.steps })
      const previous = sessions.get(sessionId)
      if (previous !== undefined) release({ accounts: [], sinks: previous.sinks, steps: [] })
      sessions.set(sessionId, {
        accounts: [...(previous?.accounts ?? []), ...held.accounts],
        sinks: held.sinks,
        steps: []
      })
    },
    keepLoaded: (loaded) => {
      const stillLoaded = new Set(loaded.map((session) => session.sessionId))
      for (const [sessionId, held] of sessions) {
        if (stillLoaded.has(sessionId)) continue

        release(held)
        sessions.delete(sessionId)
      }
    }
  }
}
