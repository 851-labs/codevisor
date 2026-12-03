import { randomUUID } from "node:crypto"

import {
  AgentRuntimeError,
  eventRouteOf,
  type CreateSessionOptions,
  type HarnessAccountContext,
  type InspectionSteps,
  type LoadedAgentSessionInfo,
  type RuntimeEventSink
} from "@codevisor/agent-runtime"

import type { WireAccount, WireSessionOptions } from "./protocol.js"
import { wireAccount, wireSessionOptions } from "./wire.js"

export interface Holder {
  readonly account: (account: HarnessAccountContext | undefined) => WireAccount | undefined
  readonly route: (sink: RuntimeEventSink) => string
  readonly answerKey: () => string
  readonly sessionOptions: (
    options: CreateSessionOptions | undefined
  ) => WireSessionOptions | undefined
  readonly callback: (callback: ServiceCallback) => number
}

export type ServiceCallback = (...args: ReadonlyArray<unknown>) => unknown

export interface Held {
  readonly accounts: ReadonlyArray<number>
  readonly answers: ReadonlyArray<string>
  readonly steps: ReadonlyArray<number>
  readonly callbacks: ReadonlyArray<number>
}

export interface RunnerRefs {
  readonly hold: () => { readonly holder: Holder; readonly held: () => Held }
  readonly account: (ref: number) => HarnessAccountContext | undefined
  readonly steps: (ref: number) => InspectionSteps | undefined
  readonly callback: (ref: number) => ServiceCallback | undefined
  readonly release: (held: Held) => void
  readonly adopt: (sessionId: string, held: Held) => void
  readonly keepLoaded: (sessions: ReadonlyArray<LoadedAgentSessionInfo>) => void
}

export const makeRunnerRefs = (): RunnerRefs => {
  let nextRef = 0
  const accounts = new Map<number, HarnessAccountContext>()
  const steps = new Map<number, InspectionSteps>()
  const callbacks = new Map<number, ServiceCallback>()
  const sessions = new Map<string, Held>()

  const add = <Value>(registry: Map<number, Value>, value: Value, held: number[]): number => {
    nextRef += 1
    registry.set(nextRef, value)
    held.push(nextRef)
    return nextRef
  }

  const release = (held: Held): void => {
    for (const ref of held.accounts) accounts.delete(ref)
    for (const ref of held.steps) steps.delete(ref)
    for (const ref of held.callbacks) callbacks.delete(ref)
  }

  return {
    hold: () => {
      const held = {
        accounts: [] as number[],
        answers: [] as string[],
        steps: [] as number[],
        callbacks: [] as number[]
      }
      const holder: Holder = {
        account: (account) =>
          account === undefined
            ? undefined
            : wireAccount(account, add(accounts, account, held.accounts)),
        route: routeOf,
        answerKey: () => {
          const key = randomUUID()
          held.answers.push(key)
          return key
        },
        sessionOptions: (options) => {
          if (options === undefined) return undefined

          const inspection = options.inspectionSteps
          const ref = inspection === undefined ? undefined : add(steps, inspection, held.steps)
          return wireSessionOptions(options, ref)
        },
        callback: (callback) => add(callbacks, callback, held.callbacks)
      }
      return { holder, held: () => held }
    },
    account: (ref) => accounts.get(ref),
    steps: (ref) => steps.get(ref),
    callback: (ref) => callbacks.get(ref),
    release,
    adopt: (sessionId, held) => {
      release({ accounts: [], answers: [], steps: held.steps, callbacks: held.callbacks })
      const previous = sessions.get(sessionId)
      sessions.set(sessionId, {
        accounts: [...(previous?.accounts ?? []), ...held.accounts],
        answers: [],
        steps: [],
        callbacks: []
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

const routeOf = (sink: RuntimeEventSink): string => {
  const route = eventRouteOf(sink)
  if (route !== undefined) return route

  throw new AgentRuntimeError({
    operation: "createAgentSession",
    message: "An agent session's events need a route the server can deliver them to"
  })
}
