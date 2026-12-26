import { openSharedCredential, sealSharedCredential } from "@codevisor/harness-manager/sign-ins"
import { makeFakeSandboxProvider, type SandboxAdapter } from "@codevisor/sandboxes/core"

import type { SandboxRuntime } from "../../src/sandboxes/services.js"

const provider = makeFakeSandboxProvider({ id: "daytona", pauses: "in-place" })
const adapter: SandboxAdapter = { definition: provider.definition, connect: () => provider }

export const testSandboxRuntime: SandboxRuntime = {
  adapters: [adapter],
  signIns: {
    open: openSharedCredential,
    seal: sealSharedCredential,
    refresh: async () => {
      throw new Error("No test sign-in refresh")
    }
  },
  detach: (work) => {
    work.catch(() => undefined)
  },
  clock: { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
  newId: () => crypto.randomUUID()
}
