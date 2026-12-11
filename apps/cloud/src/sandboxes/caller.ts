import { createAuth } from "../auth.js"
import { connectedAgentAccess } from "../connected-agent-access.js"
import type { CloudEnv } from "../env.js"
import { verifyMachineKey } from "../machine-keys.js"
import { SandboxFailure } from "./errors.js"

export interface Caller {
  readonly userId: string
  readonly deviceId?: string
  readonly connectedAgent?: string
}

export const callerOf = async (env: CloudEnv, headers: Headers): Promise<Caller> => {
  const key = headers.get("x-api-key")
  if (key !== null) {
    const machine = await verifyMachineKey(env, key)
    if (machine === undefined) throw new SandboxFailure(401, "invalid machine credential")
    return { userId: machine.userId, deviceId: machine.deviceId }
  }
  const session = await createAuth(env).api.getSession({ headers })
  if (session !== null) return { userId: session.user.id }
  const agent = await connectedAgentAccess(env, headers.get("authorization"))
  if (agent !== undefined) return { userId: agent.access.userId, connectedAgent: agent.grant.id }
  throw new SandboxFailure(401, "Sign in to Codevisor Cloud")
}

export const machineCallerOf = async (env: CloudEnv, headers: Headers) => {
  const caller = await callerOf(env, headers)
  if (caller.deviceId === undefined) {
    throw new SandboxFailure(403, "Only a machine can do this")
  }
  return { userId: caller.userId, deviceId: caller.deviceId }
}

export const isPerson = (caller: Caller): boolean =>
  caller.deviceId === undefined && caller.connectedAgent === undefined
