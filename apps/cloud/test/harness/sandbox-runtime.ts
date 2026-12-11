import { makeFakeSandboxProvider, type SandboxAdapter } from "@codevisor/sandboxes/core"

import type { SandboxRuntime } from "../../src/sandboxes/services.js"

const provider = makeFakeSandboxProvider({ id: "daytona", pauses: "in-place" })
const adapter: SandboxAdapter = { definition: provider.definition, connect: () => provider }

export const testSandboxRuntime: SandboxRuntime = {
  adapters: [adapter],
  detach: (work) => {
    work.catch(() => undefined)
  },
  clock: { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
  newId: () => crypto.randomUUID()
}
