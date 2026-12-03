import type { TerminalServerFrame } from "@codevisor/api"
import type {
  ExternalTerminalHandle,
  TerminalError,
  TerminalManager,
  TerminalProcess
} from "@codevisor/terminal"
import { Effect } from "effect"

import type { Outbox } from "./runner-callbacks.js"
import type { ExternalProcessCall, TerminalRequests } from "./terminal-protocol.js"

export interface TerminalConnections {
  readonly connect: (
    terminalId: string,
    lastOutputSeq: number,
    connection: number
  ) => Effect.Effect<void, TerminalError>
  readonly disconnect: (connection: number) => void
}

export interface ExternalTerminals {
  readonly register: (registration: TerminalRequests["registerExternalTerminal"]["params"]) => void
  readonly handle: (terminalId: string) => ExternalTerminalHandle | undefined
  readonly remove: (terminalId: string) => void
}

export interface HostedTerminals {
  readonly connections: TerminalConnections
  readonly externals: ExternalTerminals
  readonly close: () => void
}

export const hostTerminals = (
  terminals: TerminalManager,
  outbox: Outbox,
  externalProcess: (call: ExternalProcessCall) => Promise<void>
): HostedTerminals => {
  const connections = makeConnections(terminals, outbox)
  const unsubscribeTitles = terminals.subscribeTitles((sessionId, { title, activity }) =>
    outbox.send({
      type: "terminalTitle",
      sessionId,
      ...(title === undefined ? {} : { title }),
      ...(activity === undefined ? {} : { activity })
    })
  )
  return {
    connections,
    externals: makeExternals(terminals, externalProcess),
    close: () => {
      unsubscribeTitles()
      connections.closeAll()
    }
  }
}

const makeConnections = (
  terminals: TerminalManager,
  outbox: Outbox
): TerminalConnections & { readonly closeAll: () => void } => {
  const open = new Map<number, () => void>()
  const pending = new Map<number, Array<TerminalServerFrame>>()
  let flushing = false

  const flush = (): void => {
    flushing = false
    for (const [connection, frames] of pending) {
      outbox.send({ type: "terminalFrames", connection, frames })
    }
    pending.clear()
  }
  const sinkFor = (connection: number) => (frame: TerminalServerFrame) => {
    const frames = pending.get(connection)
    if (frames === undefined) pending.set(connection, [frame])
    else frames.push(frame)
    if (flushing) return

    flushing = true
    setImmediate(flush)
  }
  const disconnect = (connection: number): void => {
    open.get(connection)?.()
    open.delete(connection)
    pending.delete(connection)
  }

  return {
    connect: (terminalId, lastOutputSeq, connection) =>
      Effect.map(
        terminals.connectTerminal(terminalId, lastOutputSeq, sinkFor(connection)),
        (disconnectSink) => {
          open.set(connection, disconnectSink)
        }
      ),
    disconnect,
    closeAll: () => {
      for (const connection of open.keys()) disconnect(connection)
    }
  }
}

const makeExternals = (
  terminals: TerminalManager,
  externalProcess: (call: ExternalProcessCall) => Promise<void>
): ExternalTerminals => {
  const handles = new Map<string, ExternalTerminalHandle>()
  const forward = (call: ExternalProcessCall): Promise<void> =>
    externalProcess(call).catch(() => undefined)

  return {
    register: ({ terminalId, sessionId, normalizeNewlines, stoppable }) => {
      const process: TerminalProcess = {
        write: (data) => void forward({ terminalId, action: "write", data }),
        resize: (cols, rows) => void forward({ terminalId, action: "resize", cols, rows }),
        kill: () => void forward({ terminalId, action: "kill" }),
        ...(stoppable ? { stop: () => forward({ terminalId, action: "stop" }) } : {})
      }
      handles.set(
        terminalId,
        terminals.registerExternalTerminal({ terminalId, sessionId, normalizeNewlines }, process)
      )
    },
    handle: (terminalId) => handles.get(terminalId),
    remove: (terminalId) => {
      handles.get(terminalId)?.remove()
      handles.delete(terminalId)
    }
  }
}
