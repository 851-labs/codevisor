import { AgentRuntimeError } from "@codevisor/agent-runtime"

import type { EventInbox } from "./event-inbox.js"
import type { RunnerTransport } from "./protocol.js"
import { openClientChannel } from "./resumable-channel.js"
import { openRunnerLink, type RunnerLink, type RunnerLinkOptions } from "./runner-link.js"

export interface RunnerLinksOptions extends RunnerLinkOptions {
  readonly connect: () => RunnerTransport
  readonly reconnect?: () => RunnerTransport
  readonly reconnectDelayMs?: number
  readonly exited?: () => Promise<void>
  readonly log: (line: string) => void
  readonly onLinkClosed: (link: RunnerLink) => void
  readonly inbox: EventInbox
}

export interface RunnerLinks {
  readonly current: () => RunnerLink
  readonly existing: () => RunnerLink | undefined
  readonly loaded: () => ReturnType<RunnerLink["loaded"]>
  readonly whileStopped: <A>(work: () => Promise<A>) => Promise<A>
  readonly close: () => void
}

type LinksState = "running" | "held" | "closed"

const FIRST_RESTART_DELAY_MS = 1_000
const LAST_RESTART_DELAY_MS = 30_000
const STEADY_RUN_MS = 60_000

export const makeRunnerLinks = (options: RunnerLinksOptions): RunnerLinks => {
  let link: RunnerLink | undefined
  let state: LinksState = "running"
  let restartDelay = FIRST_RESTART_DELAY_MS
  let restartTimer: ReturnType<typeof setTimeout> | undefined
  let awaitingReplacement: Array<() => void> = []

  const replaced = (): void => {
    for (const release of awaitingReplacement.splice(0)) release()
  }

  const afterReplaced = (): Promise<void> => {
    if (state === "closed") return Promise.resolve()
    return new Promise((resolve) => awaitingReplacement.push(resolve))
  }

  const open = (): RunnerLink => {
    const replacing = awaitingReplacement
    awaitingReplacement = []
    let opened: RunnerLink
    try {
      const channel = openClientChannel({
        connect: options.connect,
        ...(options.reconnect === undefined ? {} : { reconnect: options.reconnect }),
        ...(options.reconnectDelayMs === undefined
          ? {}
          : { reconnectDelayMs: options.reconnectDelayMs })
      })
      opened = openRunnerLink(channel, options, { inbox: options.inbox, afterReplaced })
    } catch (cause) {
      for (const release of replacing) release()
      throw cause
    }
    void Promise.race([opened.caughtUp, opened.closed]).then(() => {
      for (const release of replacing) release()
    })
    const openedAt = performance.now()
    link = opened
    void opened.closed.then(() => {
      options.onLinkClosed(opened)
      if (link !== opened) return

      link = undefined
      if (state !== "running") return

      options.log("The runner stopped; starting a new one")
      restartAfter(performance.now() - openedAt)
    })
    return opened
  }

  const openInBackground = (): void => {
    try {
      open()
    } catch (cause) {
      options.log(`Couldn't start a new runner: ${messageOf(cause)}`)
    }
  }

  const restartAfter = (ranForMs: number): void => {
    if (ranForMs >= STEADY_RUN_MS) restartDelay = FIRST_RESTART_DELAY_MS
    const delay = restartDelay
    restartDelay = Math.min(restartDelay * 2, LAST_RESTART_DELAY_MS)
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      if (link === undefined && state === "running") openInBackground()
    }, delay)
    restartTimer.unref()
  }

  const current = (): RunnerLink => {
    if (link?.isOpen() === true) return link
    if (state === "held") throw runnerHeld()
    return open()
  }

  const stop = async (): Promise<void> => {
    clearTimeout(restartTimer)
    const stopping = link
    link = undefined
    stopping?.close()
    await stopping?.closed
    await options.exited?.()
  }

  const whileStopped = async <A>(work: () => Promise<A>): Promise<A> => {
    if (state !== "running") throw runnerHeld()

    state = "held"
    try {
      await stop()
      return await work()
    } finally {
      if (state === "held") {
        state = "running"
        openInBackground()
      }
    }
  }

  openInBackground()

  return {
    current,
    existing: () => (link?.isOpen() === true ? link : undefined),
    loaded: () => link?.loaded() ?? [],
    whileStopped,
    close: () => {
      state = "closed"
      clearTimeout(restartTimer)
      replaced()
      const closingLink = link
      link = undefined
      closingLink?.close()
    }
  }
}

const runnerHeld = (): AgentRuntimeError =>
  new AgentRuntimeError({
    operation: "connect",
    message: "Codevisor is moving your files to another disk. Try again in a moment."
  })

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
