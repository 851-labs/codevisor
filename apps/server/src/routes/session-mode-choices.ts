import { announcedModeId, isModeUnavailable, type RuntimeEvent } from "@codevisor/agent-runtime"
import {
  CHOSEN_MODE,
  chosenMode,
  chosenModeName,
  followsAgentMode,
  isNamedMode,
  modeForStartedAgent,
  modesIn,
  withChosenMode,
  type ModeChoices,
  type SessionModeState,
  type SessionSummary
} from "@codevisor/api"

import {
  appendAndPublish,
  HttpFailure,
  run,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"
import { asRecord } from "../unknown-values.js"

export const followAgentModeChange = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  sessionId: string,
  event: RuntimeEvent
): Promise<void> => {
  const announced = announcedModeId(event)
  if (announced === undefined) return

  const { configSelections } = await run(services.db.getSessionSummary(sessionId))
  if (chosenMode(configSelections) === undefined) return

  const choices = followsAgentMode(
    configSelections,
    await savedModes(services, sessionId),
    announced
  )
  if (choices !== undefined) await saveModeChoices(services, fanout, sessionId, choices)
}

export const settleInheritedMode = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  session: SessionSummary,
  modes: SessionModeState | undefined
): Promise<void> => {
  const chosen = chosenMode(session.configSelections)
  if (chosen === undefined || isNamedMode(chosen) || modes === undefined) return

  const choices = withChosenMode(session.configSelections, modes, modes.currentModeId)
  await saveModeChoices(services, fanout, session.id, choices)
}

export const withModeOf = async (
  services: CodevisorServerServices,
  starter: SessionSummary,
  harnessId: string,
  choices: ModeChoices | undefined
): Promise<ModeChoices | undefined> => {
  if (chosenMode(choices) !== undefined) return choices

  const modes = await savedModes(services, starter.id)
  const sameHarness = starter.harnessId === harnessId
  const mode = modeForStartedAgent(starter.configSelections, modes, sameHarness)
  return mode === undefined ? choices : { ...choices, [CHOSEN_MODE]: mode }
}

export const modeRefusal = async (
  services: CodevisorServerServices,
  session: SessionSummary,
  wanted: string | undefined,
  cause: unknown
): Promise<HttpFailure | undefined> => {
  const chosen = wanted ?? chosenMode(session.configSelections)
  if (chosen === undefined || !isModeUnavailable(cause)) return undefined

  const name = chosenModeName(await savedModes(services, session.id), chosen)
  const harness = harnessName(services, session.harnessId)
  await offerOtherModes(services, session.id, cause.modes)
  const words =
    wanted === undefined ? heldMessageWords(harness, name) : refusedChoiceWords(harness, name)
  return new HttpFailure(409, words)
}

export const savedModes = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<SessionModeState | undefined> =>
  modesIn(await run(services.db.getSessionRuntimeState(sessionId)))

export const saveModeChoices = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  sessionId: string,
  choices: ModeChoices
): Promise<void> => {
  await run(services.db.replaceSessionConfigSelections(sessionId, choices))
  const session = await run(services.db.getSessionSummary(sessionId))
  await appendAndPublish(services.db, fanout, "session.updated", session.id, session)
}

const offerOtherModes = async (
  services: CodevisorServerServices,
  sessionId: string,
  modes: SessionModeState | undefined
): Promise<void> => {
  if (modes === undefined) return
  const runtime = await run(services.db.getSessionRuntimeState(sessionId))
  await run(services.db.saveSessionRuntimeState(sessionId, { ...asRecord(runtime), modes }))
}

const harnessName = (services: CodevisorServerServices, harnessId: string): string =>
  services.agents.catalog.find(({ id }) => id === harnessId)?.name ?? "The agent"

const heldMessageWords = (harness: string, mode: string): string =>
  `This chat is set to “${mode}”, and ${harness} can't work in that mode now. Nothing was sent. Choose a mode for this chat, then send your message again.`

const refusedChoiceWords = (harness: string, mode: string): string =>
  `${harness} can't work in the mode “${mode}” now. Choose another mode.`
