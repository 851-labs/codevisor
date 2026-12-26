import type { CredentialCommand, CredentialCoordinationResult } from "@codevisor/api"
import { Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { accountRealtime } from "../realtime.js"
import { machineCallerOf } from "./caller.js"
import { SandboxFailure } from "./errors.js"
import { managerContext } from "./manager-context.js"
import { CLOUD_CREATOR } from "./manager.js"
import { isStanding } from "./records.js"
import { runnerCredential, setupForRunner } from "./runner-setup.js"
import { sandboxServices, type SandboxServices } from "./services.js"
import { requireConsent, sandboxBody, settledSandboxRequest } from "./settings-routes.js"
import { credentialReferenceFor, sandboxToken, type CredentialReference } from "./tokens.js"

export const sandboxTokenRoutes = new Hono<{ Bindings: CloudEnv }>()

sandboxTokenRoutes.post("/api/machine/sandboxes/:id/runner-setup", (c) =>
  settledSandboxRequest(c, async () => {
    const machine = await machineCallerOf(c.env, c.req.raw.headers)
    const services = sandboxServices(c.env)
    await requireConsent(services, machine.userId)
    const { deps } = managerContext(c.env, services, machine.userId)
    return c.json(await setupForRunner(deps, c.req.param("id"), machine.deviceId))
  })
)

const CREDENTIAL_ID = /^[a-zA-Z0-9_-]{16,100}$/
const TokenRequest = Schema.Struct({ rejected: Schema.optional(Schema.String) })
const Coordination = Schema.Struct({
  status: Schema.Literals(["ready", "acquired", "busy", "uncertain", "missing", "revoked"]),
  credential: Schema.optionalKey(
    Schema.Struct({ generation: Schema.Number, sealed: Schema.String, revoked: Schema.Boolean })
  )
})
const decodeCoordination = Schema.decodeUnknownSync(Coordination)

sandboxTokenRoutes.post(
  "/api/machine/sandbox-credentials/:credentialId/token",
  bodyLimit({ maxSize: 16_000 }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const credentialId = c.req.param("credentialId")
      if (!CREDENTIAL_ID.test(credentialId)) throw new SandboxFailure(400, "invalid credential id")
      const machine = await machineCallerOf(c.env, c.req.raw.headers)
      const services = sandboxServices(c.env)
      await requireConsent(services, machine.userId)
      const { deps } = managerContext(c.env, services, machine.userId)
      const assigned = (await deps.records.list()).find(
        (sandbox) =>
          sandbox.deviceId === machine.deviceId &&
          sandbox.createdOn === CLOUD_CREATOR &&
          isStanding(sandbox)
      )
      if (!assigned) throw new SandboxFailure(403, "Only your sandboxes get sign-ins this way")
      let reference: CredentialReference
      if (assigned.runner)
        reference = await runnerCredential(
          deps.environment,
          assigned.runner.accountId,
          credentialId
        )
      else reference = await credentialReferenceFor(deps.environment, credentialId)
      const { rejected } = await sandboxBody(c, TokenRequest)
      return c.json(await issueSandboxToken(c.env, services, machine.userId, reference, rejected))
    })
)

export const issueSandboxToken = async (
  env: CloudEnv,
  services: SandboxServices,
  userId: string,
  reference: CredentialReference,
  rejected?: string
) => {
  const credentialId = reference.id
  const crypto = services.runtime.signIns
  if (crypto === undefined) throw new SandboxFailure(503, "Sign-ins aren't available here")
  const realtime = accountRealtime(env, userId)
  const coordinate = async (command: CredentialCommand): Promise<CredentialCoordinationResult> => {
    const answer = await realtime.forward(`/credentials/${encodeURIComponent(credentialId)}`, {
      method: "POST",
      query: `?owner=${encodeURIComponent(CLOUD_CREATOR)}`,
      body: JSON.stringify(command)
    })
    if (!answer.ok) throw new SandboxFailure(503, "Account sync is unavailable")
    return decodeCoordination(await answer.json())
  }
  return sandboxToken(
    crypto,
    coordinate,
    services.runtime.clock,
    services.runtime.newId,
    reference,
    rejected
  )
}
