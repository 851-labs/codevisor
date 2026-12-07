import {
  MACHINE_ENVIRONMENT_NAMESPACES,
  type CredentialCommand,
  type CredentialCoordinationResult
} from "@codevisor/api"

import type { MachineEnvironment } from "./environment.js"
import { messageOf, SandboxFailure } from "./errors.js"
import { field } from "./sandbox-reach.js"
import type { SandboxClock } from "./services.js"

export interface CredentialReference {
  readonly id: string
  readonly key: string
}

export interface SignInBundle {
  readonly accessToken: string
  readonly refreshToken?: string
  readonly expiresAt: number
  readonly organizationId?: string
  readonly planType?: string
  readonly ownership: "managed" | "external"
}

export interface SignInCrypto {
  readonly open: (reference: CredentialReference, sealed: string) => SignInBundle
  readonly seal: (reference: CredentialReference, bundle: SignInBundle) => string
  readonly refresh: (bundle: SignInBundle) => Promise<SignInBundle>
}

export interface SandboxToken {
  readonly accessToken: string
  readonly expiresAt: number
  readonly accountId?: string
  readonly planType?: string
}

export type Coordinate = (command: CredentialCommand) => Promise<CredentialCoordinationResult>

const FRESH_FOR_MS = 5 * 60 * 1000
const ATTEMPTS = 20
const WAIT_MS = 1000

export const credentialReferenceFor = async (
  environment: MachineEnvironment,
  credentialId: string
): Promise<CredentialReference> => {
  for (const namespace of MACHINE_ENVIRONMENT_NAMESPACES) {
    for (const entry of await environment.entries(namespace)) {
      if (entry.deleted === true) continue
      const found = referenceIn(entry.value, credentialId)
      if (found !== undefined) return found
    }
  }
  throw new SandboxFailure(404, "Codevisor Cloud doesn't have that sign-in")
}

export const sandboxToken = async (
  crypto: SignInCrypto,
  coordinate: Coordinate,
  clock: SandboxClock,
  newId: () => string,
  reference: CredentialReference,
  rejected: string | undefined
): Promise<SandboxToken> => {
  let state = await coordinate({ action: "read" })
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const credential = usable(state)
    const bundle = crypto.open(reference, credential.sealed)
    if (bundle.expiresAt > clock.now() + FRESH_FOR_MS && bundle.accessToken !== rejected) {
      return tokenOf(bundle)
    }
    if (bundle.ownership !== "managed" || bundle.refreshToken === undefined) {
      throw new SandboxFailure(409, "Sign in to this account again on one of your machines")
    }
    const operationId = newId()
    const acquired = await coordinate({
      action: "acquire",
      generation: credential.generation,
      operationId
    })
    if (acquired.status === "ready") {
      state = acquired
      continue
    }
    if (acquired.status !== "acquired") {
      await clock.sleep(WAIT_MS)
      state = await coordinate({ action: "read" })
      continue
    }
    return refreshUnderLease(crypto, coordinate, reference, bundle, operationId)
  }
  throw new SandboxFailure(503, "Another machine is refreshing this sign-in; try again")
}

const refreshUnderLease = async (
  crypto: SignInCrypto,
  coordinate: Coordinate,
  reference: CredentialReference,
  bundle: SignInBundle,
  operationId: string
): Promise<SandboxToken> => {
  const started = await coordinate({ action: "start", operationId })
  if (started.status !== "acquired")
    throw new SandboxFailure(503, "Couldn't take this sign-in to refresh it")
  let rotated: SignInBundle
  try {
    rotated = await crypto.refresh(bundle)
  } catch (cause) {
    await coordinate({ action: "release", operationId }).catch(() => undefined)
    throw new SandboxFailure(409, `Refreshing this sign-in failed: ${messageOf(cause)}`)
  }
  const committed = await coordinate({
    action: "commit",
    operationId,
    sealed: crypto.seal(reference, rotated)
  })
  if (committed.status !== "ready")
    throw new SandboxFailure(503, "Couldn't save the refreshed sign-in")
  return tokenOf(rotated)
}

const usable = (state: CredentialCoordinationResult) => {
  if (state.status === "revoked" || state.credential?.revoked === true) {
    throw new SandboxFailure(409, "This account has been signed out")
  }
  if (state.credential === undefined) throw new SandboxFailure(404, "That sign-in no longer exists")
  return state.credential
}

const tokenOf = (bundle: SignInBundle): SandboxToken => ({
  accessToken: bundle.accessToken,
  expiresAt: bundle.expiresAt,
  ...(bundle.organizationId === undefined ? {} : { accountId: bundle.organizationId }),
  ...(bundle.planType === undefined ? {} : { planType: bundle.planType })
})

const referenceIn = (value: unknown, credentialId: string): CredentialReference | undefined => {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = referenceIn(item, credentialId)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof value !== "object" || value === null) return undefined
  const credential = field(value, "credential")
  const id = field(credential, "id")
  const key = field(credential, "key")
  if (id === credentialId && typeof key === "string") return { id, key }
  for (const inner of Object.values(value)) {
    const found = referenceIn(inner, credentialId)
    if (found !== undefined) return found
  }
  return undefined
}
