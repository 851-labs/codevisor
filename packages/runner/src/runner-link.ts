import {
  AgentRuntimeError,
  type LoadedAgentSessionInfo,
  type PromptResult
} from "@codevisor/agent-runtime"
import type { TerminalServerFrame } from "@codevisor/api"
import type { TerminalTitleStatus } from "@codevisor/terminal"
import { Option, Schema } from "effect"

import { makeByteStreams, type ByteStreams } from "./byte-streams.js"
import type { EventInbox, InboxConnection } from "./event-inbox.js"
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

export interface LinkEvents {
  readonly inbox: EventInbox
  readonly afterReplaced: () => Promise<void>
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
  readonly caughtUp: Promise<void>
  readonly closed: Promise<void>
  readonly close: () => void
}

export const openRunnerLink = (
  transport: RunnerTransport,
  options: RunnerLinkOptions,
  events: LinkEvents
): RunnerLink => {
  const state = makeLinkState(transport, events)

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
    caughtUp: state.caughtUp.promise,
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
  inbox: InboxConnection | undefined
  readonly events: LinkEvents
  readonly caughtUp: PromiseWithResolvers<void>
  readonly shutDown: () => void
  readonly close: () => void
}

const makeLinkState = (transport: RunnerTransport, events: LinkEvents): LinkState => {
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
    inbox: undefined,
    events,
    caughtUp: Promise.withResolvers<void>(),
    shutDown: () => {
      state.open = false
      state.loaded = []
      state.ready.reject(runnerStopped("connect"))
      state.inbox?.close()
      state.caughtUp.resolve()
      state.streams.closeAll(runnerStopped("stream"))
      void events.afterReplaced().then(() => {
        state.requests.settleAll((pending) => {
          const answer = answerOf(events.inbox, pending.held)
          forgetAnswers(events.inbox, pending.held)
          return answer === undefined
            ? { error: runnerStopped(pending.method) }
            : { result: answer }
        })
      })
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
  const pending = { method, held: held() }
  for (const key of pending.held.answers) state.events.inbox.watchAnswer(key)
  const { id, settled } = state.requests.start(pending)
  signal?.addEventListener("abort", () => state.send({ type: "abort", id }), { once: true })
  state.send({ type: "request", id, method, params: built })
  return await settled
}

const decodeRunnerMessage = Schema.decodeUnknownOption(RunnerMessage)

const receive = (message: RunnerMessage, state: LinkState, options: RunnerLinkOptions): void => {
  switch (message.type) {
    case "ready":
      acceptRunner(state, message, options)
      return
    case "response":
      settleResponse(state, message)
      return
    case "event":
      state.inbox?.receive(message)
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

const acceptRunner = (
  state: LinkState,
  { protocol, ...mark }: Extract<RunnerMessage, { type: "ready" }>,
  options: RunnerLinkOptions
): void => {
  if (protocol === RUNNER_PROTOCOL) {
    const inbox = state.events.inbox.open(mark, (seq) =>
      state.send({ type: "ack", journal: mark.journal, seq })
    )
    state.inbox = inbox
    void inbox.caughtUp.then(state.caughtUp.resolve)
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

  forgetAnswers(state.events.inbox, pending.held)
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

const failureOf = (error: RuntimeErrorFields): Error => {
  if (error.thrown !== undefined) return reviveThrown(error.thrown)

  const { thrown: _thrown, ...fields } = error
  return new AgentRuntimeError(fields)
}

const answerOf = (inbox: EventInbox, held: Held): PromptResult | undefined => {
  for (const key of held.answers) {
    const answer = inbox.answerFor(key)
    if (answer !== undefined) return answer
  }
  return undefined
}

const forgetAnswers = (inbox: EventInbox, held: Held): void => {
  for (const key of held.answers) inbox.forgetAnswer(key)
}

const runnerStopped = (operation: string): AgentRuntimeError =>
  new AgentRuntimeError({
    operation,
    message: "The runner stopped before it answered"
  })
