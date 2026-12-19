import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import {
  openSharedCredential,
  refreshSharedOAuth,
  sealSharedCredential
} from "@codevisor/harness-manager/sign-ins"
import { refreshOAuthGrant } from "@codevisor/mcp/oauth-grant"
import {
  daytonaAdapter,
  daytonaSdkClient,
  e2bAdapter,
  e2bSdkClient,
  instaboxAdapter,
  instaboxClient,
  modalAdapter,
  modalSdkClient,
  runpodAdapter,
  vercelAccountApi,
  vercelAdapter,
  vercelSdkClient
} from "@codevisor/sandboxes/cloud-providers"

import type { SandboxRuntime } from "./services.js"
import type { SignInCrypto } from "./tokens.js"

const signIns: SignInCrypto = {
  open: (reference, sealed) => openSharedCredential(reference, sealed),
  seal: (reference, bundle) => sealSharedCredential(reference, bundle),
  refresh: async (bundle) => {
    if (bundle.harnessId !== "mcp" && bundle.harnessId !== "plugin")
      return refreshSharedOAuth(bundle)
    const refreshed = await refreshOAuthGrant({ ...bundle, harnessId: "mcp", ownership: "managed" })
    return { ...refreshed, harnessId: bundle.harnessId }
  }
}

export const nodeSandboxRuntime = (detach: (work: Promise<unknown>) => void): SandboxRuntime => ({
  adapters: [
    e2bAdapter(e2bSdkClient),
    modalAdapter(modalSdkClient),
    vercelAdapter(vercelSdkClient, vercelAccountApi),
    daytonaAdapter(daytonaSdkClient),
    instaboxAdapter(instaboxClient),
    runpodAdapter
  ],
  detach,
  clock: { now: Date.now, sleep: (ms) => sleep(ms) },
  newId: randomUUID,
  signIns
})
