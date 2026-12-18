import { isRecord } from "@codevisor/api"

import { announcedModeId } from "./bot-session-guard.js"
import { withPlainFailureText } from "./failure-text.js"
import type { MessagePhases } from "./message-phases.js"
import { SKILLS_UPDATE } from "./session-skills.js"
import type { AgentSessionHandle, AgentSessionMetadata, RuntimeEvent } from "./types.js"
import { withStoppedAccount } from "./usage-limit-stops.js"

interface SessionState {
  readonly harnessAccountId?: string
  readonly phases: MessagePhases
  metadata: AgentSessionMetadata
}

const labelSessionEvent = (session: SessionState, event: RuntimeEvent) => {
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
  const stamped = withStoppedAccount(withPlainFailureText(event), session.harnessAccountId)
  return session.phases.label(stamped)
}

const withSteeringSupport = (
  metadata: AgentSessionMetadata,
  handle: AgentSessionHandle
): AgentSessionMetadata => ({
  ...metadata,
  supportsSteering: handle.steer !== undefined,
  ...(handle.steersAtNextStep === true ? { steersAtNextStep: true } : {})
})

export { labelSessionEvent, withSteeringSupport }
export type { SessionState }
