import type { AgentRuntimeService } from "@codevisor/agent-runtime"
import type { FileService } from "@codevisor/files"
import type { TerminalManager } from "@codevisor/terminal"
import type { CheckoutService } from "@codevisor/worktrees"
import { Option, Schema } from "effect"

import { makeByteStreams, type ByteStreams } from "./byte-streams.js"
import {
  ClientMessage,
  RUNNER_PROTOCOL,
  type RunnerFault,
  type RunnerTransport
} from "./protocol.js"
import {
  makeCallbacks,
  makeUnackedEvents,
  type Callbacks,
  type Outbox,
  type UnackedEvents
} from "./runner-callbacks.js"
import type { MethodContext } from "./runner-methods.js"
import { makeRequests, type Requests } from "./runner-requests.js"
import { hostTerminals, type HostedTerminals } from "./runner-terminal-host.js"
import { encodeValues, refusingCallbacks } from "./wire-values.js"
import { accountFromWire, sessionOptionsFromWire } from "./wire.js"

export interface RunnerHost {
  readonly launchEnvironment: (env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv>
  readonly terminalEnvironment: (env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv>
  readonly desktopResumed: () => Promise<void>
  readonly restoringTerminals: (completed: number, total: number) => void
}

export interface RunnerServices {
  readonly runtime: AgentRuntimeService
  readonly terminals: TerminalManager
  readonly saveTerminals: () => void
  readonly checkouts: CheckoutService
  readonly files: FileService
}

export interface ServedRunner {
  readonly services: RunnerServices
  readonly closed: Promise<void>
  readonly close: () => void
  readonly fault: (fault: RunnerFault) => void
}

export const serveRunner = (
  transport: RunnerTransport,
  makeServices: (host: RunnerHost) => RunnerServices
): ServedRunner => {
  const outbox = makeOutbox(transport)
  const events = makeUnackedEvents(outbox.send)
  const callbacks = makeCallbacks(outbox)
  const streams = makeByteStreams(outbox.send)
  const services = makeServices({
    launchEnvironment: callbacks.launchEnvironment,
    terminalEnvironment: callbacks.terminalEnvironment,
    desktopResumed: callbacks.desktopResumed,
    restoringTerminals: (completed, total) =>
      outbox.send({ type: "terminalsRestoring", completed, total })
  })
  const terminals = hostTerminals(services.terminals, outbox, callbacks.externalProcess)
  const requests = makeRequests(
    services.runtime,
    outbox,
    methodContext({ services, outbox, events, callbacks, terminals, streams })
  )

  transport.onMessage((raw) => {
    const message = decodeClientMessage(raw)
    if (Option.isSome(message)) receive(message.value, { requests, events, callbacks, streams })
  })
  const closed = new Promise<void>((resolve) => {
    transport.onClose(() => {
      outbox.close()
      terminals.close()
      events.releaseAll()
      callbacks.failAll()
      requests.abortAll()
      streams.closeAll(new Error("The server disconnected from the runner"))
      resolve()
    })
  })
  outbox.send({ type: "ready", protocol: RUNNER_PROTOCOL })

  return {
    services,
    closed,
    close: transport.close,
    fault: (fault) => outbox.send({ type: "fault", ...fault })
  }
}

interface Inbound {
  readonly requests: Requests
  readonly events: UnackedEvents
  readonly callbacks: Callbacks
  readonly streams: ByteStreams
}

const decodeClientMessage = Schema.decodeUnknownOption(ClientMessage)

const receive = (message: ClientMessage, inbound: Inbound): void => {
  switch (message.type) {
    case "request":
      void inbound.requests.handle(message)
      return
    case "abort":
      inbound.requests.abort(message.id)
      return
    case "ack":
      inbound.events.ack(message.seq)
      return
    case "reply":
      inbound.callbacks.reply(message)
      return
    case "streamChunk":
    case "streamEnd":
    case "streamCredit":
    case "streamCancel":
      inbound.streams.handle(message)
  }
}

const makeOutbox = (transport: RunnerTransport): Outbox => {
  let open = true
  return {
    send: (message) => {
      if (open) transport.send(message)
    },
    isOpen: () => open,
    close: () => {
      open = false
    }
  }
}

interface ContextParts {
  readonly services: RunnerServices
  readonly outbox: Outbox
  readonly events: UnackedEvents
  readonly callbacks: Callbacks
  readonly terminals: HostedTerminals
  readonly streams: ByteStreams
}

const methodContext = ({
  services,
  outbox,
  events,
  callbacks,
  terminals,
  streams
}: ContextParts): MethodContext => {
  const enterStep = (ref: number, step: string) => outbox.send({ type: "step", ref, step })
  return {
    runtime: services.runtime,
    account: (wire) => (wire === undefined ? undefined : accountFromWire(wire, callbacks)),
    sink: events.sinkFor,
    sessionOptions: (wire) =>
      wire === undefined ? undefined : sessionOptionsFromWire(wire, enterStep),
    terminals: services.terminals,
    connections: terminals.connections,
    externals: terminals.externals,
    saveTerminals: services.saveTerminals,
    checkouts: services.checkouts,
    files: services.files,
    streams,
    callback:
      (ref) =>
      (...args) =>
        outbox.send({ type: "callback", ref, args: encodeValues(args, refusingCallbacks) })
  }
}
