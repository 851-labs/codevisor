import type { RunnerTransport } from "./protocol.js"
import { openRunnerLink, type RunnerLink, type RunnerLinkOptions } from "./runner-link.js"

export interface RunnerLinksOptions extends RunnerLinkOptions {
  readonly connect: () => RunnerTransport
  readonly log: (line: string) => void
  readonly onLinkClosed: (link: RunnerLink) => void
}

export interface RunnerLinks {
  readonly current: () => RunnerLink
  readonly existing: () => RunnerLink | undefined
  readonly loaded: () => ReturnType<RunnerLink["loaded"]>
  readonly close: () => void
}

const FIRST_RESTART_DELAY_MS = 1_000
const LAST_RESTART_DELAY_MS = 30_000
const STEADY_RUN_MS = 60_000

export const makeRunnerLinks = (options: RunnerLinksOptions): RunnerLinks => {
  let link: RunnerLink | undefined
  let closing = false
  let restartDelay = FIRST_RESTART_DELAY_MS
  let restartTimer: ReturnType<typeof setTimeout> | undefined

  const open = (): RunnerLink => {
    const opened = openRunnerLink(options.connect(), options)
    const openedAt = performance.now()
    link = opened
    void opened.closed.then(() => {
      options.onLinkClosed(opened)
      if (link !== opened) return

      link = undefined
      if (closing) return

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
      if (link === undefined && !closing) openInBackground()
    }, delay)
    restartTimer.unref()
  }

  openInBackground()

  return {
    current: () => (link?.isOpen() === true ? link : open()),
    existing: () => (link?.isOpen() === true ? link : undefined),
    loaded: () => link?.loaded() ?? [],
    close: () => {
      closing = true
      clearTimeout(restartTimer)
      const closingLink = link
      link = undefined
      closingLink?.close()
    }
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
