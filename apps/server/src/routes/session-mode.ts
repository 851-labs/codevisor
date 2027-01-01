import { modeAfterPlan, withChosenMode } from "@codevisor/api"

import { run, type CodevisorServerServices, type EventFanout } from "../server-context.js"
import { saveModeChoices } from "./session-mode-choices.js"
import { withSessionMutation } from "./session-operations.js"
import { loadAgentSessionFor } from "./session-workspace.js"

export const chooseSessionMode = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  modeId: string
): Promise<void> =>
  withSessionMutation(services, sessionId, async () => {
    const before = await savedChoices(services, sessionId)
    const agent = await loadAgentSessionFor(services, fanout, serverId, sessionId, { modeId })
    await saveModeChoices(services, fanout, sessionId, withChosenMode(before, agent.modes, modeId))

    try {
      await run(services.agents.setMode(agent.sessionId, modeId))
    } catch (cause) {
      await saveModeChoices(services, fanout, sessionId, before)
      throw cause
    }
  })

export const leavePlanMode = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string
): Promise<void> =>
  withSessionMutation(services, sessionId, async () => {
    const before = await savedChoices(services, sessionId)
    const agent = await loadAgentSessionFor(services, fanout, serverId, sessionId)
    const modeId = modeAfterPlan(before, agent.modes)
    if (modeId === undefined) return

    await run(services.agents.setMode(agent.sessionId, modeId))
    await saveModeChoices(services, fanout, sessionId, withChosenMode(before, agent.modes, modeId))
  })

const savedChoices = async (services: CodevisorServerServices, sessionId: string) =>
  (await run(services.db.getSessionSummary(sessionId))).configSelections ?? {}
