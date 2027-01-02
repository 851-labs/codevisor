import { isRecord } from "@codevisor/api"
import { Effect } from "effect"

import type { AgentRuntimeConfig } from "./agent-runtime-types.js"
import { announcedModeId } from "./bot-session-guard.js"
import {
  locateExecutableOnPath,
  locateHarnessBinary as locateDefinitionBinary
} from "./executable-locator.js"
import { withPlainFailureText } from "./failure-text.js"
import { harnessCatalog } from "./harness-catalog.js"
import { makeMessagePhases, type MessagePhases } from "./message-phases.js"
import { SKILLS_UPDATE } from "./session-skills.js"
import {
  runtimeEffect,
  type AgentProvider,
  type AgentRuntimeError,
  type AgentSessionHandle,
  type AgentSessionMetadata,
  type HarnessAccountContext,
  type HarnessDefinition,
  type ProviderEnvironment,
  type ProviderId,
  type RuntimeEmit,
  type RuntimeEvent,
  type RuntimeEventSink
} from "./types.js"
import { withStoppedAccount } from "./usage-limit-stops.js"
import { makeVersionProber } from "./version-probe.js"

export interface ManagedSession {
  readonly harnessId: string
  readonly harnessAccountId?: string
  readonly cwd: string
  readonly eventSource: EventSource
  readonly handle: AgentSessionHandle
  metadata: AgentSessionMetadata
  sink: RuntimeEventSink
  chain: Promise<void>
  readonly phases: MessagePhases
  readonly turnWatchers: Set<() => void>
  isInTurn: boolean
}

interface EventSource {
  turnBeforeOpen: Array<RuntimeEvent> | undefined
}

export interface AgentRuntimeState {
  currentEnv: NodeJS.ProcessEnv
  envRefresh: Promise<void> | undefined
}

export const makeAgentRuntimeCore = (config: AgentRuntimeConfig) => {
  const state: AgentRuntimeState = {
    currentEnv: config.env ?? process.env,
    envRefresh: undefined
  }
  const locateExecutable = config.locateExecutable ?? locateExecutableOnPath
  const executableExists =
    config.executableExists ??
    ((name, environment) => locateExecutable(name, environment) !== undefined)
  const environment: ProviderEnvironment = {
    get env() {
      return state.currentEnv
    },
    envFor: async (cwd) => {
      const env = await (config.resolveDirectoryEnv?.(cwd) ?? state.currentEnv)
      return (await config.launchEnvironment?.(env)) ?? env
    },
    executableExists,
    locateExecutable
  }
  const versions = makeVersionProber(
    config.readVersionOutput === undefined ? {} : { readVersionOutput: config.readVersionOutput }
  )
  const locateHarnessBinary = (definition: HarnessDefinition): string | undefined =>
    locateDefinitionBinary(definition, environment)
  const locateReadyBinaries = (): ReadonlyArray<string> =>
    harnessCatalog.flatMap((definition) => {
      const path = locateHarnessBinary(definition)
      return path === undefined ? [] : [path]
    })
  const providers = new Map<ProviderId, AgentProvider>()
  for (const factory of config.providerFactories ?? []) {
    const provider = factory(environment)
    providers.set(provider.id, provider)
  }
  for (const provider of Object.values(config.providers ?? {})) {
    providers.set(provider.id, provider)
  }
  const sessions = new Map<string, ManagedSession>()
  const lifecycleTails = new Map<string, Promise<void>>()

  const withSessionLifecycle = async <A>(
    sessionId: string,
    operation: () => Promise<A>
  ): Promise<A> => {
    const previous = lifecycleTails.get(sessionId) ?? Promise.resolve()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolvePromise) => {
      release = resolvePromise
    })
    const tail = previous.then(() => gate)
    lifecycleTails.set(sessionId, tail)
    await previous
    try {
      return await operation()
    } finally {
      release?.()
      if (lifecycleTails.get(sessionId) === tail) {
        lifecycleTails.delete(sessionId)
      }
    }
  }

  const dispatch = (eventSource: EventSource, event: RuntimeEvent): Promise<void> => {
    const session = sessions.get(event.subjectId)
    if (session === undefined || session.eventSource !== eventSource) {
      return Promise.resolve()
    }
    noteTurn(session, event)
    if (isRecord(event.payload)) {
      const payload = event.payload
      if (event.kind === "session.updated" && Array.isArray(payload.configOptions)) {
        session.metadata = {
          ...session.metadata,
          configOptions: payload.configOptions as AgentSessionMetadata["configOptions"]
        }
      }
      const modeId = announcedModeId(event)
      if (modeId !== undefined && session.metadata.modes !== undefined) {
        session.metadata = {
          ...session.metadata,
          modes: { ...session.metadata.modes, currentModeId: modeId }
        }
      }
      if (
        event.kind === "session.output" &&
        payload.sessionUpdate === SKILLS_UPDATE &&
        Array.isArray(payload.skills) &&
        typeof payload.invocationPrefix === "string"
      ) {
        session.metadata = {
          ...session.metadata,
          skills: {
            invocationPrefix: payload.invocationPrefix,
            skills: payload.skills as NonNullable<AgentSessionMetadata["skills"]>["skills"],
            ...(Array.isArray(payload.commands)
              ? { commands: payload.commands as ReadonlyArray<string> }
              : {})
          }
        }
      }
    }
    let next = session.chain
    const stamped = withStoppedAccount(withPlainFailureText(event), session.harnessAccountId)
    for (const labeled of session.phases.label(stamped)) {
      next = next
        .then(() => session.sink(labeled))
        .then(
          () => undefined,
          /* v8 ignore next */
          () => undefined
        )
    }
    session.chain = next
    return next
  }

  const createSessionEmitter = (): {
    readonly eventSource: EventSource
    readonly emit: RuntimeEmit
  } => {
    const eventSource: EventSource = { turnBeforeOpen: [] }
    return {
      eventSource,
      emit: (event) => {
        const { turnBeforeOpen } = eventSource
        if (turnBeforeOpen === undefined) return dispatch(eventSource, event)

        if (turnBeforeOpen.length > 0 || startsTurn(event)) turnBeforeOpen.push(event)
        return Promise.resolve()
      }
    }
  }

  const deliverTurnBeforeOpen = (eventSource: EventSource): void => {
    const events = eventSource.turnBeforeOpen ?? []
    eventSource.turnBeforeOpen = undefined
    for (const event of events) void dispatch(eventSource, event)
  }

  const definitionFor = (
    harnessId: string
  ): Effect.Effect<
    { readonly definition: HarnessDefinition; readonly provider: AgentProvider },
    AgentRuntimeError
  > =>
    runtimeEffect("resolveHarness", () => {
      const definition = harnessCatalog.find((candidate) => candidate.id === harnessId)
      if (definition === undefined) {
        throw new Error(`Unknown harness: ${harnessId}`)
      }
      if (definition.disabledReason !== undefined) {
        throw new Error(`${definition.name} is unavailable: ${definition.disabledReason}`)
      }
      const provider = providers.get(definition.provider)
      /* v8 ignore next 3 */
      if (provider === undefined) {
        throw new Error(`No provider registered for harness: ${harnessId}`)
      }
      return { definition, provider }
    })

  const manageSession = (
    harnessId: string,
    metadata: AgentSessionMetadata,
    cwd: string,
    handle: AgentSessionHandle,
    eventSource: EventSource,
    sink: RuntimeEventSink,
    account?: HarnessAccountContext
  ): AgentSessionMetadata => {
    const sessionId = metadata.sessionId
    const previous = sessions.get(sessionId)
    if (previous !== undefined && previous.handle !== handle) {
      void Effect.runPromise(previous.handle.close).catch(() => undefined)
    }
    const described = withSteeringSupport(metadata, handle)
    sessions.set(sessionId, {
      chain: Promise.resolve(),
      cwd,
      eventSource,
      handle,
      harnessId,
      ...(account === undefined ? {} : { harnessAccountId: account.id }),
      metadata: described,
      phases: makeMessagePhases(),
      turnWatchers: new Set(),
      isInTurn: false,
      sink
    })
    deliverTurnBeforeOpen(eventSource)
    return described
  }

  const sessionFor = (sessionId: string): Effect.Effect<ManagedSession, AgentRuntimeError> =>
    runtimeEffect("sessionFor", () => {
      const session = sessions.get(sessionId)
      if (session === undefined) {
        throw new Error(`Agent session is not loaded: ${sessionId}`)
      }
      return session
    })

  return {
    config,
    createSessionEmitter,
    definitionFor,
    locateHarnessBinary,
    locateReadyBinaries,
    manageSession,
    providers,
    sessionFor,
    sessions,
    state,
    versions,
    untilTurnEnds,
    withSessionLifecycle
  }
}

const turnState = ({ kind, payload }: RuntimeEvent): unknown =>
  kind === "session.updated" && isRecord(payload) ? payload.turnState : undefined

const startsTurn = (event: RuntimeEvent): boolean => turnState(event) === "started"

const noteTurn = (session: ManagedSession, event: RuntimeEvent): void => {
  const state = turnState(event)
  if (state === "started") session.isInTurn = true
  if (state !== "ended") return

  session.isInTurn = false
  for (const wake of session.turnWatchers) wake()
  session.turnWatchers.clear()
}

const untilTurnEnds = (session: ManagedSession): Promise<void> => {
  if (!session.isInTurn) return Promise.resolve()
  return new Promise((resolve) => session.turnWatchers.add(resolve))
}

export type AgentRuntimeCore = ReturnType<typeof makeAgentRuntimeCore>

export const withSteeringSupport = (
  metadata: AgentSessionMetadata,
  handle: AgentSessionHandle
): AgentSessionMetadata => ({
  ...metadata,
  supportsSteering: handle.steer !== undefined,
  ...(handle.steersAtNextStep === true ? { steersAtNextStep: true } : {})
})
