import { toBase64Url } from "@codevisor/cloud-crypto"
import { sharedOAuthIdentity } from "@codevisor/harness-manager/sign-ins"
import { Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { accountRealtime } from "../realtime.js"
import { machineCallerOf } from "./caller.js"
import {
  activeAssignment,
  assignedIntegrations,
  type SandboxGrant
} from "./environment-integrations.js"
import { SandboxFailure } from "./errors.js"
import { managerContext } from "./manager-context.js"
import type { ManagerDeps } from "./manager-deps.js"
import { CLOUD_CREATOR } from "./manager.js"
import {
  pinnedRunnerHarness,
  runnerCredential,
  setupForRunner,
  validateRunnerToken
} from "./runner-setup.js"
import { sandboxServices, type SandboxServices } from "./services.js"
import { requireConsent, sandboxBody, settledSandboxRequest } from "./settings-routes.js"
import {
  credentialReferenceFor,
  sandboxToken,
  type Coordinate,
  type CredentialReference,
  type SignInBundle
} from "./tokens.js"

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
      const grant = await assignedGrant(deps, machine.deviceId, credentialId)
      const { rejected } = await sandboxBody(c, TokenRequest)
      const token = await issueSandboxToken(
        c.env,
        services,
        machine.userId,
        grant.reference,
        rejected,
        (bundle) => {
          try {
            grant.validate(bundle)
          } catch {
            throw unassigned()
          }
        }
      )
      return c.json(grant.deliver(token))
    })
)

const unassigned = () => new SandboxFailure(403, "That sign-in isn't assigned to this sandbox")

const assignedGrant = async (
  deps: ManagerDeps,
  deviceId: string,
  credentialId: string
): Promise<SandboxGrant> => {
  const sandbox = activeAssignment(await deps.records.list(), deviceId)
  const { environment, userId } = deps
  const { grants } = await assignedIntegrations(environment, userId, deviceId)
  const integration = grants.get(credentialId)
  if (integration) return integration

  if (!sandbox.runner) {
    const reference = await credentialReferenceFor(environment, credentialId)
    return {
      reference,
      validate: ({ harnessId }) => {
        if (harnessId === "plugin" || harnessId === "mcp") throw unassigned()
      },
      deliver: (bundle) => bundle
    }
  }

  const harnessId = pinnedRunnerHarness(sandbox)
  const { accountId } = sandbox.runner
  const reference = await runnerCredential(environment, accountId, credentialId, harnessId)
  return {
    reference,
    validate: validateRunnerToken(harnessId, accountId),
    deliver: (bundle) => bundle
  }
}

export const seedSandboxCredential = async (
  env: CloudEnv,
  services: SandboxServices,
  userId: string,
  bundle: SignInBundle,
  previous?: CredentialReference
): Promise<CredentialReference> => {
  const signIns = requireSignIns(services)
  if (previous) {
    const coordinate = credentialCoordinator(env, userId, previous.id)
    const state = await coordinate({ action: "read" })
    if (state.status === "ready" && state.credential && !state.credential.revoked) {
      const held = signIns.open(previous, state.credential.sealed)
      if (
        held.authMethod !== bundle.authMethod ||
        sharedOAuthIdentity(held) !== sharedOAuthIdentity(bundle)
      )
        throw unassigned()
      const sealed = signIns.seal(previous, bundle)
      await rotateCredential(
        coordinate,
        state.credential.generation,
        services.runtime.newId(),
        sealed
      )
      return previous
    }
    if (state.status !== "missing" && state.status !== "revoked")
      throw new SandboxFailure(409, "This sign-in is being updated. Try again.")
  }
  const id = services.runtime.newId()
  const key = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  const sealed = signIns.seal({ id, key }, bundle)
  const coordinate = credentialCoordinator(env, userId, id)
  const seeded = await coordinate({ action: "seed", sealed })
  if (seeded.status !== "ready" || seeded.credential?.sealed !== sealed)
    throw new SandboxFailure(503, "Couldn't save the sign-in")
  return { id, key }
}

const rotateCredential = async (
  coordinate: Coordinate,
  generation: number,
  operationId: string,
  sealed: string
) => {
  const acquired = await coordinate({ action: "acquire", generation, operationId })
  if (acquired.status !== "acquired")
    throw new SandboxFailure(409, "This sign-in is being updated. Try again.")
  const started = await coordinate({ action: "start", operationId })
  if (started.status !== "acquired")
    throw new SandboxFailure(409, "Couldn't update this sign-in. Try again.")
  const saved = await coordinate({ action: "commit", operationId, sealed })
  if (saved.status !== "ready" || saved.credential?.sealed !== sealed)
    throw new SandboxFailure(503, "Couldn't save the sign-in")
}

export const issueSandboxToken = async (
  env: CloudEnv,
  services: SandboxServices,
  userId: string,
  reference: CredentialReference,
  rejected?: string,
  validate?: (bundle: SignInBundle) => void
) =>
  sandboxToken(
    requireSignIns(services),
    credentialCoordinator(env, userId, reference.id),
    services.runtime.clock,
    services.runtime.newId,
    reference,
    rejected,
    validate
  )

const requireSignIns = (services: SandboxServices) => {
  const signIns = services.runtime.signIns
  if (!signIns) throw new SandboxFailure(503, "Sign-ins aren't available here")
  return signIns
}

export const credentialCoordinator = (
  env: CloudEnv,
  userId: string,
  credentialId: string
): Coordinate => {
  const realtime = accountRealtime(env, userId)
  return async (command) => {
    const answer = await realtime.forward(`/credentials/${encodeURIComponent(credentialId)}`, {
      method: "POST",
      query: `?owner=${encodeURIComponent(CLOUD_CREATOR)}`,
      body: JSON.stringify(command)
    })
    if (!answer.ok) throw new SandboxFailure(503, "Account sync is unavailable")
    return decodeCoordination(await answer.json())
  }
}
