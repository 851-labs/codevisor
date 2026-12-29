import {
  SHARED_ACCOUNTS_NAMESPACE,
  type CredentialCommand,
  type CredentialCoordinationResult
} from "@codevisor/api"
import {
  sealedReferenceIn,
  withoutRefreshToken,
  type SharedTokenBundle
} from "@codevisor/harness-manager/sign-ins"

import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import type { SandboxClock } from "./services.js"

export interface CredentialReference {
  readonly id: string
  readonly key: string
}

export type SignInBundle = SharedTokenBundle

export interface SignInCrypto {
  readonly open: (reference: CredentialReference, sealed: string) => SignInBundle
  readonly seal: (reference: CredentialReference, bundle: SignInBundle) => string
  readonly refresh: (bundle: SignInBundle) => Promise<SignInBundle>
}

export type SandboxToken = SharedTokenBundle

export type Coordinate = (command: CredentialCommand) => Promise<CredentialCoordinationResult>

const FRESH_FOR_MS = 5 * 60 * 1000
const ATTEMPTS = 20
const WAIT_MS = 1000

export const credentialReferenceFor = async (
  environment: MachineEnvironment,
  credentialId: string
): Promise<CredentialReference> => {
  for (const namespace of [SHARED_ACCOUNTS_NAMESPACE, "harness-accounts", "harness-credentials"]) {
    for (const entry of await environment.entries(namespace)) {
      if (entry.deleted === true) continue
      const found = sealedReferenceIn(entry.value, credentialId)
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
  rejected: string | undefined,
  validate?: (bundle: SignInBundle) => void
): Promise<SandboxToken> => {
  let state = await coordinate({ action: "read" })
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const credential = usable(state)
    const bundle = crypto.open(reference, credential.sealed)
    validate?.(bundle)
    if (bundle.expiresAt > clock.now() + FRESH_FOR_MS && bundle.accessToken !== rejected) {
      return tokenOf(bundle)
    }
    if (bundle.ownership !== "managed" || bundle.refreshToken === undefined) {
      throw new SandboxFailure(409, "Sign in to this account again in Codevisor")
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
    return refreshUnderLease(crypto, coordinate, reference, bundle, operationId, validate)
  }
  throw new SandboxFailure(503, "Another machine is refreshing this sign-in; try again")
}

const refreshUnderLease = async (
  crypto: SignInCrypto,
  coordinate: Coordinate,
  reference: CredentialReference,
  bundle: SignInBundle,
  operationId: string,
  validate?: (bundle: SignInBundle) => void
): Promise<SandboxToken> => {
  const started = await coordinate({ action: "start", operationId })
  if (started.status !== "acquired")
    throw new SandboxFailure(503, "Couldn't take this sign-in to refresh it")
  let rotated: SignInBundle
  try {
    rotated = await crypto.refresh(bundle)
    validate?.(rotated)
  } catch (cause) {
    await coordinate({ action: "release", operationId }).catch(() => undefined)
    if (cause instanceof SandboxFailure) throw cause
    throw new SandboxFailure(409, "Refreshing this sign-in failed. Reconnect it in Codevisor.")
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

const tokenOf = (bundle: SignInBundle): SandboxToken => withoutRefreshToken(bundle)
