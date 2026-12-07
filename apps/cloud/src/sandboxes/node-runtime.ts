import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import {
  isSharedTokenBundle,
  openSharedCredential,
  refreshSharedOAuth,
  sealSharedCredential,
  type SharedTokenBundle
} from "@codevisor/harness-manager/sign-ins"
import { refreshOAuthGrant } from "@codevisor/mcp/oauth-grant"
import {
  daytonaAdapter,
  daytonaSdkClient,
  e2bAdapter,
  e2bSdkClient,
  modalAdapter,
  modalSdkClient,
  vercelAccountApi,
  vercelAdapter,
  vercelSdkClient
} from "@codevisor/sandboxes/cloud-providers"

import type { SandboxRuntime } from "./services.js"
import type { SignInBundle, SignInCrypto } from "./tokens.js"

const sharedBundle = (bundle: SignInBundle): SharedTokenBundle => {
  if (!isSharedTokenBundle(bundle)) throw new Error("That isn't a sign-in Codevisor can refresh")
  return bundle
}

const signIns: SignInCrypto = {
  open: (reference, sealed) => openSharedCredential(reference, sealed),
  seal: (reference, bundle) => sealSharedCredential(reference, sharedBundle(bundle)),
  refresh: async (bundle) => {
    const shared = sharedBundle(bundle)
    if (shared.harnessId !== "mcp" && shared.harnessId !== "plugin")
      return refreshSharedOAuth(shared)
    const refreshed = await refreshOAuthGrant({ ...shared, harnessId: "mcp", ownership: "managed" })
    return { ...refreshed, harnessId: shared.harnessId }
  }
}

export const nodeSandboxRuntime = (detach: (work: Promise<unknown>) => void): SandboxRuntime => ({
  adapters: [
    daytonaAdapter(daytonaSdkClient),
    e2bAdapter(e2bSdkClient),
    vercelAdapter(vercelSdkClient, vercelAccountApi),
    modalAdapter(modalSdkClient)
  ],
  detach,
  clock: { now: Date.now, sleep: (ms) => sleep(ms) },
  newId: randomUUID,
  signIns
})
