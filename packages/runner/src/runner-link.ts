import { AgentRuntimeError, type LoadedAgentSessionInfo } from "@codevisor/agent-runtime"
import type { TerminalServerFrame } from "@codevisor/api"
import type { TerminalTitleStatus } from "@codevisor/terminal"
import { Option, Schema } from "effect"

import { makeByteStreams, type ByteStreams } from "./byte-streams.js"
import { makePendingCalls } from "./pending-calls.js"
import {
  RUNNER_PROTOCOL,
  RunnerMessage,
  type ClientMessage,
  type ParamsOf,
  type ResultOf,
  type RunnerFault,
  type RunnerMethod,
  type RunnerTransport,
  type RuntimeErrorFields
} from "./protocol.js"
import { answerCallback, type CallbackOptions } from "./runner-link-callbacks.js"
import { makeRunnerRefs, type Held, type Holder, type RunnerRefs } from "./runner-refs.js"
import { reviveThrown } from "./thrown-errors.js"
import { decodeValues, refusingDecodeHooks } from "./wire-values.js"

export interface RunnerLinkOptions extends CallbackOptions {
  readonly onFault: (fault: RunnerFault) => void
  readonly onTerminalFrames: (
    connection: number,
    frames: ReadonlyArray<TerminalServerFrame>
  ) => void
  readonly onTerminalTitle: (sessionId: string, status: TerminalTitleStatus) => void
  readonly onTerminalsRestoring: (completed: number, total: number) => void
}

export interface RunnerLink {
  readonly request: <M extends RunnerMethod>(
    method: M,
    params: (holder: Holder) => ParamsOf<M>,
    signal?: AbortSignal
  ) => Promise<ResultOf<M>>
  readonly streams: Pick<ByteStreams, "send" | "receive">
  readonly loaded: () => ReadonlyArray<LoadedAgentSessionInfo>
  readonly isOpen: () => boolean
  readonly ready: Promise<void>
  readonly closed: Promise<void>
  readonly close: () => void
}

export const openRunnerLink = (
  transport: RunnerTransport,
  options: RunnerLinkOptions
): RunnerLink => {
  const state = makeLinkState(transport)

  transport.onMessage((raw) => {
    const message = decodeRunnerMessage(raw)
    if (Option.isSome(message)) receive(message.value, state, options)
  })
  const closed = new Promise<void>((resolve) => {
    transport.onClose(() => {
      state.shutDown()
      resolve()
    })
  })

  return {
    request: async (method, params, signal) => {
      await state.ready.promise
      return requestOn(state, method, params, signal)
    },
    streams: { send: state.streams.send, receive: state.streams.receive },
    loaded: () => state.loaded,
    isOpen: () => state.open,
    ready: state.ready.promise,
    closed,
    close: transport.close
  }
}

interface PendingRequest {
  readonly method: RunnerMethod
  readonly held: Held
}

interface LinkState {
  readonly send: (message: ClientMessage) => void
  readonly refs: RunnerRefs
  readonly streams: ByteStreams
  readonly requests: ReturnType<typeof makePendingCalls<PendingRequest>>
  readonly ready: PromiseWithResolvers<void>
  loaded: ReadonlyArray<LoadedAgentSessionInfo>
  open: boolean
  readonly shutDown: () => void
  readonly close: () => void
}

const makeLinkState = (transport: RunnerTransport): LinkState => {
  const state: LinkState = {
    send: (message) => {
      if (state.open) transport.send(message)
    },
    refs: makeRunnerRefs(),
    streams: makeByteStreams((message) => state.send(message)),
    requests: makePendingCalls<PendingRequest>(),
    ready: Promise.withResolvers<void>(),
    loaded: [],
    open: true,
    shutDown: () => {
      state.open = false
      state.loaded = []
      state.ready.reject(runnerStopped("connect"))
      state.requests.rejectAll((pending) => runnerStopped(pending.method))
      state.streams.closeAll(runnerStopped("stream"))
    },
    close: transport.close
  }
  state.ready.promise.catch(() => undefined)
  return state
}

const requestOn = async <M extends RunnerMethod>(
  state: LinkState,
  method: M,
  params: (holder: Holder) => ParamsOf<M>,
  signal: AbortSignal | undefined
): Promise<ResultOf<M>> => {
  if (!state.open) throw runnerStopped(method)

  const { holder, held } = state.refs.hold()
  const built = params(holder)
  const { id, settled } = state.requests.start({ method, held: held() })
  signal?.addEventListener("abort", () => state.send({ type: "abort", id }), { once: true })
  state.send({ type: "request", id, method, params: built })
  return await settled
}

const decodeRunnerMessage = Schema.decodeUnknownOption(RunnerMessage)

const receive = (message: RunnerMessage, state: LinkState, options: RunnerLinkOptions): void => {
  switch (message.type) {
    case "ready":
      acceptRunner(state, message.protocol, options)
      return
    case "response":
      settleResponse(state, message)
      return
    case "event":
      deliverEvent(state, message)
      return
    case "call":
      void answerCallback(state.refs, options, message).then((reply) => state.send(reply))
      return
    case "step":
      state.refs.steps(message.ref)?.enter(message.step)
      return
    case "loaded":
      state.loaded = message.sessions
      state.refs.keepLoaded(message.sessions)
      return
    case "fault":
      options.onFault(message)
      return
    case "callback":
      state.refs.callback(message.ref)?.(...decodeValues(message.args, refusingDecodeHooks))
      return
    case "terminalFrames":
      options.onTerminalFrames(message.connection, message.frames)
      return
    case "terminalTitle":
      options.onTerminalTitle(message.sessionId, {
        title: message.title,
        activity: message.activity
      })
      return
    case "terminalsRestoring":
      options.onTerminalsRestoring(message.completed, message.total)
      return
    case "streamChunk":
    case "streamEnd":
    case "streamCredit":
    case "streamCancel":
      state.streams.handle(message)
  }
}

const acceptRunner = (state: LinkState, protocol: number, options: RunnerLinkOptions): void => {
  if (protocol === RUNNER_PROTOCOL) {
    state.ready.resolve()
    return
  }

  options.onFault({
    origin: "handshake",
    message: `The runner speaks protocol ${String(protocol)}, but this server speaks ${String(RUNNER_PROTOCOL)}`
  })
  state.close()
}

const settleResponse = (
  state: LinkState,
  { id, result, error }: Extract<RunnerMessage, { type: "response" }>
): void => {
  const pending = state.requests.context(id)
  if (pending === undefined) return

  const sessionId = error === undefined ? startedSessionId(pending.method, result) : undefined
  if (sessionId === undefined) state.refs.release(pending.held)
  else state.refs.adopt(sessionId, pending.held)
  if (error === undefined) state.requests.resolve(id, result)
  else state.requests.reject(id, failureOf(error))
}

const startedSessionId = (method: RunnerMethod, result: unknown): string | undefined => {
  if (method === "createAgentSession" && typeof result === "string") return result
  if (method !== "loadAgentSession") return undefined

  return Option.getOrUndefined(decodeLoadedSessionId(result))?.sessionId
}

const decodeLoadedSessionId = Schema.decodeUnknownOption(
  Schema.Struct({ sessionId: Schema.String })
)

const deliverEvent = (
  state: LinkState,
  message: Extract<RunnerMessage, { type: "event" }>
): void => {
  const acknowledge = () => state.send({ type: "ack", seq: message.seq })
  const sink = state.refs.sink(message.sink)
  if (sink === undefined) {
    acknowledge()
    return
  }

  void Promise.resolve()
    .then(() => sink(message.event))
    .then(acknowledge, acknowledge)
}

const failureOf = (error: RuntimeErrorFields): Error => {
  if (error.thrown !== undefined) return reviveThrown(error.thrown)

  const { thrown: _thrown, ...fields } = error
  return new AgentRuntimeError(fields)
}

const runnerStopped = (operation: string): AgentRuntimeError =>
  new AgentRuntimeError({
    operation,
    message: "The runner stopped before it answered"
  })
