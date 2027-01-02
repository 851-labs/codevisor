import {
  AgentRuntimeError,
  harnessCatalog,
  type AgentRuntimeService
} from "@codevisor/agent-runtime"
import type { FileService } from "@codevisor/files"
import type { TerminalManagerService } from "@codevisor/terminal"
import type { CheckoutService } from "@codevisor/worktrees"
import { Effect } from "effect"

import { makeEventInbox, type EventDestinations } from "./event-inbox.js"
import { openLateEventFiles } from "./late-event-files.js"
import { makeRunnerLinks, type RunnerLinks, type RunnerLinksOptions } from "./runner-links.js"
import { runnerCheckouts, runnerFiles } from "./runner-services.js"
import { runnerSessionMethods, type RunnerCall } from "./runner-session-methods.js"
import { makeRunnerTerminals } from "./runner-terminals.js"

export interface RunnerOptions extends Omit<
  RunnerLinksOptions,
  "onTerminalFrames" | "onTerminalTitle" | "externalProcess" | "onLinkClosed" | "inbox"
> {
  readonly refreshLocalEnvironment: () => Promise<unknown>
  readonly lateEventsFolder: string
}

export interface Runner {
  readonly agents: AgentRuntimeService
  readonly terminals: TerminalManagerService
  readonly checkouts: CheckoutService
  readonly files: FileService
  readonly started: Promise<void>
  readonly saveTerminals: () => Promise<void>
  readonly events: RunnerEvents
  readonly whileStopped: <A>(work: () => Promise<A>) => Promise<A>
  readonly close: () => void
}

export interface RunnerEvents {
  readonly deliverTo: (destinations: EventDestinations) => void
  readonly delivered: () => Promise<void>
}

export const connectRunner = (options: RunnerOptions): Runner => {
  const terminals = makeRunnerTerminals(() => links)
  const inbox = makeEventInbox({
    log: options.log,
    lateEvents: openLateEventFiles(options.lateEventsFolder)
  })
  const links = makeRunnerLinks({
    ...options,
    ...terminals.linkOptions,
    onLinkClosed: terminals.linkClosed,
    inbox
  })
  return {
    agents: runnerAgents(links, options),
    terminals: terminals.service,
    checkouts: runnerCheckouts(() => links),
    files: runnerFiles(() => links),
    started: started(links),
    saveTerminals: terminals.save,
    events: { deliverTo: inbox.deliverTo, delivered: () => delivered(links) },
    whileStopped: (work) => links.whileStopped(work).finally(() => started(links)),
    close: links.close
  }
}

const runnerAgents = (links: RunnerLinks, options: RunnerOptions): AgentRuntimeService => {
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
    ...runnerSessionMethods(call)
  }
}

const started = async (links: RunnerLinks): Promise<void> => {
  const link = links.existing()
  if (link === undefined) return

  await Promise.race([link.ready, link.closed]).catch(() => undefined)
}

const delivered = async (links: RunnerLinks): Promise<void> => {
  await started(links)
  const link = links.existing()
  if (link === undefined) return

  await Promise.race([link.caughtUp, link.closed])
}

const refreshLocal = (options: RunnerOptions): Effect.Effect<unknown, AgentRuntimeError> =>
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
