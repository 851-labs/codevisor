import {
  isModeUnavailable,
  withRunningThoughtLevel,
  type HarnessAccountContext
} from "@codevisor/agent-runtime"
import {
  modeChoices,
  withoutModeChoices,
  type CreateSessionRequest,
  type ModeChoices,
  type Project,
  type SessionSummary
} from "@codevisor/api"

import {
  HttpFailure,
  run,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"
import { withBotSessionOption } from "./bot-session-modes.js"
import { sessionEventSink } from "./session-events.js"
import { withModeOf } from "./session-mode-choices.js"

export const resolveSessionAccount = async (
  services: CodevisorServerServices,
  payload: CreateSessionRequest
): Promise<{
  readonly accountContext: HarnessAccountContext | undefined
  readonly harnessAccountId: string | undefined
}> => {
  let accountContext: HarnessAccountContext | undefined
  if (payload.harnessAccountId === undefined) {
    accountContext = await services.auth?.activeAccountContext(payload.harnessId)
  } else {
    accountContext = await services.auth?.accountContext(payload.harnessAccountId)
  }
  /* v8 ignore next */
  if (
    services.auth !== undefined &&
    accountContext === undefined &&
    payload.deferAgentSession !== true
  ) {
    throw new HttpFailure(409, "Select a signed-in harness account before creating a session")
  }
  return { accountContext, harnessAccountId: payload.harnessAccountId ?? accountContext?.id }
}

export const withStartPicks = async (
  services: CodevisorServerServices,
  payload: CreateSessionRequest
): Promise<CreateSessionRequest> => {
  const sourceAgentId = payload.createdByAgentId ?? payload.forkedFromAgentId
  if (sourceAgentId === undefined) return payload

  const parent = await run(services.db.getSessionSummary(sourceAgentId)).catch(() => undefined)
  if (parent === undefined) return payload

  const picks = payload.configSelections ?? (await inheritedPicks(services, payload, parent))
  const configSelections = await picksInModeOf(services, payload, parent, picks)
  return configSelections === undefined ? payload : { ...payload, configSelections }
}

const picksInModeOf = async (
  services: CodevisorServerServices,
  payload: CreateSessionRequest,
  parent: SessionSummary,
  picks: ModeChoices | undefined
): Promise<ModeChoices | undefined> => {
  if (!continuesChat(payload, parent)) {
    return withModeOf(services, parent, payload.harnessId, picks)
  }
  return withNoneAsMissing({ ...modeChoices(parent.configSelections), ...picks })
}

const continuesChat = (payload: CreateSessionRequest, parent: SessionSummary): boolean =>
  payload.createdByAgentId === undefined && parent.harnessId === payload.harnessId

const withNoneAsMissing = (choices: ModeChoices): ModeChoices | undefined =>
  Object.keys(choices).length === 0 ? undefined : choices

const inheritedPicks = async (
  services: CodevisorServerServices,
  payload: CreateSessionRequest,
  parent: SessionSummary
): Promise<ModeChoices | undefined> => {
  if (parent.harnessId !== payload.harnessId) return undefined

  const unavailable = parent.unavailableConfigSelections ?? {}
  const inherited = Object.entries(withoutModeChoices(parent.configSelections ?? {})).filter(
    ([configId, value]) => unavailable[configId] !== value
  )
  const runtime = await run(services.db.getSessionRuntimeState(parent.id))
  return withNoneAsMissing({
    ...withRunningThoughtLevel(undefined, runtime),
    ...Object.fromEntries(inherited)
  })
}

export const startSessionAgent = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  project: Project,
  payload: CreateSessionRequest,
  cwd: string,
  accountContext: HarnessAccountContext | undefined
): Promise<string> => {
  const sink = sessionEventSink(services, fanout, serverId, sessionId)
  const toolGateway = await services.mcp?.issueGateway(sessionId, project.id, sink)
  if (payload.deferAgentSession === true) return ""
  return (
    payload.agentSessionId ??
    (await run(
      services.agents.createAgentSession(
        payload.harnessId,
        cwd,
        sink,
        forChat(accountContext, sessionId),
        toolGateway,
        withBotSessionOption(
          project,
          payload.configSelections === undefined
            ? undefined
            : { configSelections: payload.configSelections }
        )
      )
    ).catch(refuseWithoutMode))
  )
}

const refuseWithoutMode = (cause: unknown): never => {
  if (isModeUnavailable(cause)) throw new HttpFailure(409, cause.message)
  throw cause
}

export const forChat = (
  account: HarnessAccountContext | undefined,
  chatId: string
): HarnessAccountContext | undefined => account?.forChat?.(chatId) ?? account
