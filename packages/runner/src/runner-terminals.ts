import { randomUUID } from "node:crypto"

import type { TerminalServerFrame } from "@codevisor/api"
import {
  terminalCreateResponse,
  TerminalError,
  type TerminalManagerService,
  type TerminalProcess,
  type TerminalTitleListener,
  type TerminalTitleStatus
} from "@codevisor/terminal"
import { Effect } from "effect"

import type { ParamsOf, ResultOf } from "./protocol.js"
import type { RunnerLink, RunnerLinkOptions } from "./runner-link.js"
import type { RunnerLinks } from "./runner-links.js"
import type { ExternalProcessCall, TerminalMethod } from "./terminal-protocol.js"

export interface RunnerTerminals {
  readonly service: TerminalManagerService
  readonly linkOptions: Pick<
    RunnerLinkOptions,
    "onTerminalFrames" | "onTerminalTitle" | "externalProcess"
  >
  readonly linkClosed: (link: RunnerLink) => void
  readonly stop: () => Promise<void>
}

interface Connection {
  readonly link: RunnerLink
  readonly sink: (frame: TerminalServerFrame) => void
  readonly lost: (() => void) | undefined
}

export const makeRunnerTerminals = (links: () => RunnerLinks): RunnerTerminals => {
  let nextConnection = 0
  const connections = new Map<number, Connection>()
  const titles = makeTitles()
  const externals = new Map<string, TerminalProcess>()

  const request = <M extends TerminalMethod>(
    method: M,
    params: ParamsOf<M>,
    on?: RunnerLink
  ): Effect.Effect<ResultOf<M>, TerminalError> =>
    Effect.tryPromise({
      try: (signal) => (on ?? links().current()).request(method, () => params, signal),
      catch: (cause) => asTerminalError(method, cause)
    })
  const send = <M extends TerminalMethod>(method: M, params: ParamsOf<M>, on?: RunnerLink) => {
    void Effect.runPromise(request(method, params, on)).catch(() => undefined)
  }

  const connectTerminal: TerminalManagerService["connectTerminal"] = (
    terminalId,
    lastOutputSeq,
    sink,
    lost
  ) =>
    Effect.try({
      try: () => links().current(),
      catch: (cause) => asTerminalError("connectTerminal", cause)
    }).pipe(
      Effect.flatMap((link) => {
        nextConnection += 1
        const connection = nextConnection
        connections.set(connection, { link, sink, lost })
        return request("connectTerminal", { terminalId, lastOutputSeq, connection }, link).pipe(
          Effect.onError(() => Effect.sync(() => connections.delete(connection))),
          Effect.as(() => {
            if (connections.delete(connection)) send("disconnectTerminal", { connection }, link)
          })
        )
      })
    )

  const registerExternalTerminal: TerminalManagerService["registerExternalTerminal"] = (
    config,
    process
  ) => {
    const terminalId = config.terminalId ?? randomUUID()
    externals.set(terminalId, process)
    send("registerExternalTerminal", {
      terminalId,
      sessionId: config.sessionId,
      normalizeNewlines: config.normalizeNewlines === true,
      stoppable: process.stop !== undefined
    })
    return {
      terminalId,
      response: terminalCreateResponse(terminalId, 1),
      output: (data) => send("externalTerminalOutput", { terminalId, data }),
      exit: (exitCode) =>
        send("externalTerminalExit", {
          terminalId,
          ...(exitCode === undefined ? {} : { exitCode })
        }),
      remove: () => {
        externals.delete(terminalId)
        send("removeExternalTerminal", { terminalId })
      }
    }
  }

  return {
    service: {
      createTerminal: (terminalRequest, envOverrides) =>
        request("createTerminal", {
          request: terminalRequest,
          ...(envOverrides === undefined ? {} : { envOverrides })
        }),
      connectTerminal,
      handleClientFrame: (terminalId, frame) => request("handleClientFrame", { terminalId, frame }),
      releaseClient: (terminalId, clientId) => send("releaseClient", { terminalId, clientId }),
      closeTerminal: (terminalId) => request("closeTerminal", { terminalId }),
      closeTerminalForSession: (sessionId) => request("closeTerminalForSession", { sessionId }),
      closeTerminalsForSessionPrefix: (prefix) =>
        request("closeTerminalsForSessionPrefix", { prefix }),
      readScreen: (terminalId, format) => request("readScreen", { terminalId, format }),
      registerExternalTerminal,
      subscribeTitles: titles.subscribe
    },
    linkOptions: {
      onTerminalFrames: (connection, frames) => {
        const sink = connections.get(connection)?.sink
        if (sink !== undefined) for (const frame of frames) sink(frame)
      },
      onTerminalTitle: titles.publish,
      externalProcess: (call) => runExternal(externals.get(call.terminalId), call)
    },
    linkClosed: (link) => {
      for (const [connection, open] of connections) {
        if (open.link !== link) continue

        connections.delete(connection)
        open.lost?.()
      }
      titles.clear()
    },
    stop: async () => {
      const link = links().existing()
      if (link !== undefined) await Effect.runPromise(request("stopTerminals", {}, link))
    }
  }
}

const runExternal = async (
  process: TerminalProcess | undefined,
  call: ExternalProcessCall
): Promise<void> => {
  if (process === undefined) return

  switch (call.action) {
    case "write":
      process.write(call.data)
      return
    case "resize":
      process.resize(call.cols, call.rows)
      return
    case "kill":
      process.kill()
      return
    case "stop":
      await process.stop?.()
  }
}

const makeTitles = () => {
  const listeners = new Set<TerminalTitleListener>()
  const shown = new Set<string>()
  const publish = (sessionId: string, status: TerminalTitleStatus): void => {
    if (status.title === undefined && status.activity === undefined) shown.delete(sessionId)
    else shown.add(sessionId)
    for (const listener of listeners) listener(sessionId, status)
  }
  return {
    publish,
    subscribe: (listener: TerminalTitleListener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    clear: () => {
      for (const sessionId of shown) publish(sessionId, { title: undefined, activity: undefined })
    }
  }
}

const asTerminalError = (operation: string, cause: unknown): TerminalError => {
  if (cause instanceof TerminalError) return cause

  const fields =
    typeof cause === "object" && cause !== null && "operation" in cause
      ? { operation: String(cause.operation) }
      : { operation }
  return new TerminalError({
    ...fields,
    message: cause instanceof Error ? cause.message : String(cause)
  })
}
