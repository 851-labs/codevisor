import { createAuth } from "../auth.js"
import type { CloudEnv } from "../env.js"
import { verifyMachineKey } from "../machine-keys.js"
import { SandboxFailure } from "./errors.js"

export interface Caller {
  readonly userId: string
  readonly deviceId?: string
}

export const callerOf = async (env: CloudEnv, headers: Headers): Promise<Caller> => {
  const key = headers.get("x-api-key")
  if (key !== null) {
    const machine = await verifyMachineKey(env, key)
    if (machine === undefined) throw new SandboxFailure(401, "invalid machine credential")
    return { userId: machine.userId, deviceId: machine.deviceId }
  }
  const session = await createAuth(env).api.getSession({ headers })
  if (session === null) throw new SandboxFailure(401, "Sign in to Codevisor Cloud")
  return { userId: session.user.id }
}

export const machineCallerOf = async (env: CloudEnv, headers: Headers) => {
  const caller = await callerOf(env, headers)
  if (caller.deviceId === undefined) {
    throw new SandboxFailure(403, "Only a machine can do this")
  }
  return { userId: caller.userId, deviceId: caller.deviceId }
}
