import {
  chosenMode,
  chosenModeName,
  CHOSEN_MODE,
  isNamedMode,
  offeredMode,
  type SessionConfigOption,
  type SessionModeState
} from "@codevisor/api"
import { Effect } from "effect"

import type { GuardedSession } from "./bot-session-guard.js"
import {
  AgentRuntimeError,
  runtimeError,
  type AgentSessionHandle,
  type AgentSessionMetadata,
  type CreateSessionOptions
} from "./types.js"

export const withTurnInChosenMode = (
  options: CreateSessionOptions | undefined
): CreateSessionOptions | undefined => {
  const chosen = chosenMode(options?.configSelections)
  const turn = options?.resumeInterruptedTurn
  if (chosen === undefined || turn === undefined) return options

  if (!isNamedMode(chosen)) throw modeUnavailable(undefined, chosen)
  return { ...options, resumeInterruptedTurn: { ...turn, modeId: chosen } }
}

export const startInChosenMode = async (
  session: GuardedSession,
  options: CreateSessionOptions | undefined,
  replaced: AgentSessionMetadata | undefined
): Promise<AgentSessionMetadata> => {
  const chosen = chosenMode(options?.configSelections) ?? replaced?.modes?.currentModeId
  if (chosen === undefined) return session.metadata

  try {
    return await applyMode(session, chosen)
  } catch (cause) {
    await Effect.runPromise(session.handle.close).catch(() => undefined)
    throw cause
  }
}

const applyMode = async (
  { metadata, handle }: GuardedSession,
  chosen: string
): Promise<AgentSessionMetadata> => {
  const change = modeChange(metadata, handle, chosen)
  if (change === undefined) throw modeUnavailable(metadata.modes, chosen)

  try {
    return await change()
  } catch (cause) {
    throw modeUnavailable(metadata.modes, chosen, cause)
  }
}

type ModeChange = () => Promise<AgentSessionMetadata>

const modeChange = (
  metadata: AgentSessionMetadata,
  handle: AgentSessionHandle,
  chosen: string
): ModeChange | undefined => {
  const { modes } = metadata
  const modeId = offeredMode(modes, chosen)
  if (modes !== undefined && modeId !== undefined) {
    return () => switchMode(metadata, modes, handle, modeId)
  }

  const option = metadata.configOptions.find((candidate) => offersMode(candidate, chosen))
  if (option === undefined) return undefined
  return () => pickMode(metadata, option, handle, chosen)
}

const switchMode = async (
  metadata: AgentSessionMetadata,
  modes: SessionModeState,
  handle: AgentSessionHandle,
  modeId: string
): Promise<AgentSessionMetadata> => {
  if (modes.currentModeId === modeId) return metadata

  await Effect.runPromise(handle.setMode(modeId))
  return { ...metadata, modes: { ...modes, currentModeId: modeId } }
}

const pickMode = async (
  metadata: AgentSessionMetadata,
  option: SessionConfigOption,
  handle: AgentSessionHandle,
  value: string
): Promise<AgentSessionMetadata> => {
  if (option.currentValue === value) return metadata

  const configOptions = await Effect.runPromise(handle.setConfigOption(option.id, value))
  return { ...metadata, configOptions }
}

const offersMode = (option: SessionConfigOption, value: string): boolean =>
  option.id === CHOSEN_MODE &&
  option.options.some((entry) =>
    "group" in entry
      ? entry.options.some((choice) => choice.value === value)
      : entry.value === value
  )

const modeUnavailable = (
  modes: SessionModeState | undefined,
  chosen: string,
  cause?: unknown
): AgentRuntimeError =>
  new AgentRuntimeError({
    operation: "setMode",
    message: unavailableWords(chosenModeName(modes, chosen), cause),
    modeUnavailable: true,
    ...(modes === undefined ? {} : { modes })
  })

const unavailableWords = (name: string, cause: unknown): string => {
  if (cause === undefined) return `The agent doesn't offer the mode “${name}”.`
  return `The agent couldn't switch to the mode “${name}”: ${runtimeError("setMode", cause).message}`
}
