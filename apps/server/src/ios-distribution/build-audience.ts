import { remoteSessionKey, type SessionSummary } from "@codevisor/api"

type Agent = Pick<SessionSummary, "createdByAgentId" | "createdByAgentMachineId" | "isDetached">

export type BuildAudience = (builderId: string, callerKey: string) => Promise<boolean>

export const makeBuildAudience = (
  machineId: string,
  agent: (sessionId: string) => Promise<Agent>
): BuildAudience => {
  const includes: BuildAudience = async (builderId, callerKey) => {
    if (sameChat(builderId, callerKey)) return true

    const { createdByAgentId, createdByAgentMachineId, isDetached } = await agent(builderId)
    if (createdByAgentId === undefined || isDetached === true) return false
    if (createdByAgentMachineId === undefined || createdByAgentMachineId === machineId)
      return includes(createdByAgentId, callerKey)
    return sameChat(remoteSessionKey(createdByAgentMachineId, createdByAgentId), callerKey)
  }
  return includes
}

const sameChat = (first: string, second: string): boolean =>
  first.toLowerCase() === second.toLowerCase()
