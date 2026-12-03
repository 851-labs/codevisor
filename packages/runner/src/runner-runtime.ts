import {
  AgentRuntimeError,
  harnessCatalog,
  type AgentRuntimeService
} from "@codevisor/agent-runtime"
import { Effect } from "effect"

import type { RunnerTransport } from "./protocol.js"
import { openRunnerLink, type RunnerLink, type RunnerLinkOptions } from "./runner-link.js"
import { runnerSessionMethods, type RunnerCall } from "./runner-session-methods.js"

export interface RunnerRuntimeOptions extends RunnerLinkOptions {
  readonly connect: () => RunnerTransport
  readonly refreshLocalEnvironment: () => Promise<unknown>
  readonly log: (line: string) => void
}

export interface RunnerRuntime extends AgentRuntimeService {
  readonly close: () => void
}

export const makeRunnerRuntime = (options: RunnerRuntimeOptions): RunnerRuntime => {
  const links = makeLinks(options)
  const call: RunnerCall = (method, params) =>
    Effect.tryPromise({
      try: (signal) => links.current().request(method, params, signal),
      catch: (cause) => asRuntimeError(method, cause)
    })

  return {
    catalog: harnessCatalog,
    discoverHarnesses: call("discoverHarnesses", () => ({})),
    refreshEnvironment: Effect.all(
      [refreshLocal(options), call("refreshEnvironment", () => ({}))],
      { concurrency: "unbounded", discard: true }
    ),
    refreshHarnessVersions: (harnessIds) => call("refreshHarnessVersions", () => ({ harnessIds })),
    loadedAgentSessionIds: () => links.loaded().map((session) => session.sessionId),
    loadedAgentSessions: links.loaded,
    ...runnerSessionMethods(call),
    close: links.close
  }
}

interface Links {
  readonly current: () => RunnerLink
  readonly loaded: () => ReturnType<RunnerLink["loaded"]>
  readonly close: () => void
}

const makeLinks = (options: RunnerRuntimeOptions): Links => {
  let link: RunnerLink | undefined

  const open = (): RunnerLink => {
    const opened = openRunnerLink(options.connect(), options)
    link = opened
    void opened.closed.then(() => {
      if (link !== opened) return

      link = undefined
      options.log("The runner stopped; the next agent request starts a new one")
    })
    return opened
  }

  return {
    current: () => (link?.isOpen() === true ? link : open()),
    loaded: () => link?.loaded() ?? [],
    close: () => {
      const closing = link
      link = undefined
      closing?.close()
    }
  }
}

const refreshLocal = (options: RunnerRuntimeOptions): Effect.Effect<unknown, AgentRuntimeError> =>
  Effect.tryPromise({
    try: options.refreshLocalEnvironment,
    catch: (cause) => asRuntimeError("refreshEnvironment", cause)
  })

const asRuntimeError = (operation: string, cause: unknown): AgentRuntimeError => {
  if (cause instanceof AgentRuntimeError) return cause

  return new AgentRuntimeError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause)
  })
}
