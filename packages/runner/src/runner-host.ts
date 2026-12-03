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
import { makeCallbacks, type Callbacks, type Outbox } from "./runner-callbacks.js"
import type { EventDelivery, EventSender } from "./runner-events.js"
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

export interface HostedRunner {
  readonly serve: (transport: RunnerTransport) => ServedRunner
  readonly services: () => RunnerServices | undefined
  readonly fault: (fault: RunnerFault) => void
}

interface Connected {
  readonly outbox: Outbox
  readonly callbacks: Callbacks
}

export const hostRunner = (
  makeServices: (host: RunnerHost) => RunnerServices,
  delivery: EventDelivery
): HostedRunner => {
  let connected: Connected | undefined
  let services: RunnerServices | undefined
  const viaServer = <A>(use: (callbacks: Callbacks) => Promise<A>): Promise<A> =>
    connected === undefined ? Promise.reject(serverAway()) : use(connected.callbacks)
  const host: RunnerHost = {
    launchEnvironment: (env) => viaServer((callbacks) => callbacks.launchEnvironment(env)),
    terminalEnvironment: (env) => viaServer((callbacks) => callbacks.terminalEnvironment(env)),
    desktopResumed: () => viaServer((callbacks) => callbacks.desktopResumed()),
    restoringTerminals: (completed, total) =>
      connected?.outbox.send({ type: "terminalsRestoring", completed, total })
  }

  return {
    services: () => services,
    fault: (fault) => connected?.outbox.send({ type: "fault", ...fault }),
    serve: (transport) => {
      const outbox = makeOutbox(transport)
      const callbacks = makeCallbacks(outbox)
      const current = { outbox, callbacks }
      connected = current
      outbox.send({ type: "ready", protocol: RUNNER_PROTOCOL, ...delivery.backlog() })
      const events = delivery.attach(outbox.send)
      transport.onResumed?.(events.resend)
      services ??= makeServices(host)
      return serveConnection(transport, { services, outbox, callbacks, events, delivery }, () => {
        if (connected === current) connected = undefined
      })
    }
  }
}

export const serveRunner = (
  transport: RunnerTransport,
  makeServices: (host: RunnerHost) => RunnerServices,
  delivery: EventDelivery
): ServedRunner => hostRunner(makeServices, delivery).serve(transport)

interface ConnectionParts {
  readonly services: RunnerServices
  readonly outbox: Outbox
  readonly callbacks: Callbacks
  readonly events: EventSender
  readonly delivery: EventDelivery
}

const serveConnection = (
  transport: RunnerTransport,
  { services, outbox, callbacks, events, delivery }: ConnectionParts,
  disconnected: () => void
): ServedRunner => {
  const streams = makeByteStreams(outbox.send)
  const terminals = hostTerminals(services.terminals, outbox, callbacks.externalProcess)
  const requests = makeRequests(
    services.runtime,
    outbox,
    methodContext({ services, outbox, delivery, callbacks, terminals, streams }),
    events.afterEarlierEvents
  )

  transport.onMessage((raw) => {
    const message = decodeClientMessage(raw)
    if (Option.isSome(message)) receive(message.value, { requests, events, callbacks, streams })
  })
  const closed = new Promise<void>((resolve) => {
    transport.onClose(() => {
      disconnected()
      outbox.close()
      terminals.close()
      events.detach()
      callbacks.failAll()
      requests.abortConnectionWork()
      streams.closeAll(new Error("The server disconnected from the runner"))
      resolve()
    })
  })
  return {
    services,
    closed,
    close: transport.close,
    fault: (fault) => outbox.send({ type: "fault", ...fault })
  }
}

const serverAway = (): Error => new Error("The Codevisor server isn't connected to the runner")

interface Inbound {
  readonly requests: Requests
  readonly events: EventSender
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
      inbound.events.confirm(message.journal, message.seq)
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
  readonly delivery: EventDelivery
  readonly callbacks: Callbacks
  readonly terminals: HostedTerminals
  readonly streams: ByteStreams
}

const methodContext = ({
  services,
  outbox,
  delivery,
  callbacks,
  terminals,
  streams
}: ContextParts): MethodContext => {
  const enterStep = (ref: number, step: string) => outbox.send({ type: "step", ref, step })
  return {
    runtime: services.runtime,
    account: (wire) => (wire === undefined ? undefined : accountFromWire(wire, callbacks)),
    sink: delivery.sinkFor,
    answering: delivery.answering,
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
