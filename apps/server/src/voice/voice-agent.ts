import type { ThreadParticipant } from "@codevisor/api"
import type { ThreadParty } from "@codevisor/db"

export const VOICE_AGENT_NAME = "Voice assistant"

export const SPOKEN_REPLY_NOTE =
  "The user said this to you on a voice call. Your replies in this thread are read aloud to them."

const VOICE_AGENT_ID = "5ca11ed0-0000-4000-8000-000000000001"

export const voiceAgentOn = (machineId: string): ThreadParty => ({
  kind: "agent",
  agentId: VOICE_AGENT_ID,
  machineId,
  name: VOICE_AGENT_NAME
})

export const isVoiceAgent = (participant: ThreadParticipant): boolean =>
  participant.botId === undefined && participant.agentId === VOICE_AGENT_ID
