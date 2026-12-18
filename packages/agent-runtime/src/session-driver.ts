import { isRecord } from "@codevisor/api"
import type { ProviderRequest, ProviderSession, SessionProvider } from "@lil-tech/harness-kit"
import { Effect } from "effect"

import { announcedModeId, sessionGuardFor } from "./bot-session-guard.js"
import { makeMessagePhases } from "./message-phases.js"
import { labelSessionEvent, withSteeringSupport, type SessionState } from "./session-events.js"
import type {
  AgentProvider,
  AgentSessionHandle,
  CreatedAgentSession,
  CreateSessionOptions,
  HarnessAccountContext,
  HarnessDefinition,
  PromptInput,
  PromptResult,
  RuntimeEvent,
  RuntimeEventSink,
  ToolGatewayConfig
} from "./types.js"

interface StartContext {
  readonly account: HarnessAccountContext | undefined
  readonly toolGateway: ToolGatewayConfig | undefined
  readonly options: CreateSessionOptions | undefined
}

interface ChatState extends SessionState {
  readonly bot: boolean
  readonly selected: Map<string, string>
  mode?: string
}

interface ChatProtocol {
  context: StartContext
  event: RuntimeEvent
  input: string | PromptInput
  result: PromptResult
  controls: AgentSessionHandle
  metadata: ChatState
}

type Connection = ProviderRequest<ChatProtocol>
type Target = { readonly id?: string; readonly parent?: string }

const sessionDriver = (
  definition: HarnessDefinition,
  provider: AgentProvider
): SessionProvider<ChatProtocol> => {
  const connect = async (
    request: Connection,
    target: Target
  ): Promise<ProviderSession<ChatProtocol>> => {
    const options = {
      ...connectionOptions(request, target),
      waitForRecovery: () => request.waitForRecovery()
    }
    const guard = sessionGuardFor(options)
    const emit = guard.emit((event) => request.emit(event))
    const { account, toolGateway } = request.context
    const args = [request.cwd, emit, account, toolGateway, options] as const
    const open = async (): Promise<CreatedAgentSession> => {
      if (target.id === undefined) {
        return Effect.runPromise(provider.createSession(definition, ...args), {
          signal: request.signal
        })
      }
      const loaded = await Effect.runPromise(provider.loadSession(definition, target.id, ...args), {
        signal: request.signal
      })
      const metadata = loaded.metadata ?? { sessionId: loaded.sessionId, configOptions: [] }
      return { handle: loaded.handle, metadata }
    }
    const created = await open()
    try {
      const { handle, metadata } = guard.adopt(created)
      const selected = new Map(request.previous?.selected)
      if (!request.previous && options.configSelections) {
        for (const { id, currentValue } of metadata.configOptions) {
          if (Object.hasOwn(options.configSelections, id)) selected.set(id, currentValue)
        }
      }
      const state: ChatState = {
        metadata: withSteeringSupport(metadata, handle),
        bot: options?.bot === true,
        ...(account && { harnessAccountId: account.id }),
        phases: makeMessagePhases(),
        selected
      }
      if (request.previous?.mode !== undefined) state.mode = request.previous.mode
      if (request.previous) await restoreSettings(handle, state)
      return bind(handle, state)
    } catch (error) {
      await Effect.runPromise(created.handle.close).catch(() => undefined)
      throw error
    }
  }
  return {
    start: (request) => connect(request, {}),
    fork: (parent, request) => connect(request, { parent }),
    resume: (id, request) => connect(request, { id })
  }
}

const deliverSessionEvent =
  (sink: RuntimeEventSink) => async (state: ChatState, event: RuntimeEvent) => {
    if (event.subjectId !== state.metadata.sessionId) return
    const labeled = labelSessionEvent(state, event)
    if (event.kind === "session.updated" && isRecord(event.payload)) {
      const { configId, value } = event.payload
      if (typeof configId === "string" && typeof value === "string") {
        state.selected.set(configId, value)
        if (Array.isArray(event.payload.configOptions)) rememberEffectiveSettings(state)
      }
    }
    const modeId = announcedModeId(event)
    if (modeId !== undefined) state.mode = modeId
    for (const item of labeled) await sink(item)
  }

const rememberEffectiveSettings = (state: ChatState) => {
  const selected = state.metadata.configOptions.filter((option) => state.selected.has(option.id))
  state.selected.clear()
  for (const option of selected) state.selected.set(option.id, option.currentValue)
}

const connectionOptions = (
  request: Connection,
  target: Target
): CreateSessionOptions | undefined => {
  const options = request.context.options
  if (target.parent !== undefined) return { ...options, forkFrom: target.parent }
  if (!request.previous) return options
  return {
    ...(options?.bot && { bot: true }),
    configSelections: Object.fromEntries(request.previous.selected)
  }
}

const restoreSettings = async (handle: AgentSessionHandle, state: ChatState) => {
  for (const [id, value] of state.selected) {
    const option = state.metadata.configOptions.find((current) => current.id === id)
    if (option === undefined || option.currentValue === value) continue
    const configOptions = await Effect.runPromise(handle.setConfigOption(id, value))
    state.metadata = { ...state.metadata, configOptions }
  }
  const modes = state.metadata.modes
  if (state.mode === undefined || modes?.currentModeId === state.mode) return
  await Effect.runPromise(handle.setMode(state.mode))
  if (modes) state.metadata = { ...state.metadata, modes: { ...modes, currentModeId: state.mode } }
}

const bind = (handle: AgentSessionHandle, state: ChatState): ProviderSession<ChatProtocol> => ({
  id: state.metadata.sessionId,
  metadata: state,
  controls: handle,
  resumable: handle.resumable !== false,
  ...(handle.exited && { exited: handle.exited }),
  ...(handle.canRelease && { canRelease: handle.canRelease }),
  prompt: (input) => Effect.runPromise(handle.prompt(input)),
  cancel: () => Effect.runPromise(handle.cancel),
  ...(handle.pauseForRestart && {
    pauseForRestart: () => Effect.runPromise(handle.pauseForRestart!)
  }),
  close: () => Effect.runPromise(handle.close)
})

export { sessionDriver, deliverSessionEvent }
export type { ChatProtocol, StartContext }
