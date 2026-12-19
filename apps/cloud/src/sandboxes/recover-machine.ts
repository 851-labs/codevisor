import type { CreatedMachine, SandboxProvider } from "@codevisor/sandboxes/core"

import { SANDBOX_OWNER_TAG, type ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"

const MACHINE_WAIT_MS = 3 * 60 * 1000

export const recoverMachine = async (
  deps: ManagerDeps,
  provider: SandboxProvider,
  sandbox: StoredSandbox,
  platform: unknown
): Promise<CreatedMachine> => {
  const { clock } = deps.services.runtime
  const deadline = clock.now() + MACHINE_WAIT_MS
  let id = sandbox.providerMachineId
  while (clock.now() < deadline) {
    if (!id) {
      const tagged = (await provider.list(SANDBOX_OWNER_TAG)).filter(
        (machine) =>
          machine.tags.owner === SANDBOX_OWNER_TAG && machine.tags.machine === sandbox.provisionId
      )
      if (tagged.length > 1) throw new Error("Multiple VMs matched this setup attempt.")
      id = tagged[0]?.providerMachineId
    }
    if (id) {
      const status = await provider.status(id)
      if (status.state === "running") {
        const fallback =
          platform === "win32" || platform === "darwin" ? platform : provider.definition.platform
        return {
          providerMachineId: id,
          platform: sandbox.platform ?? fallback,
          ...(status.expiresAt === undefined ? {} : { expiresAt: status.expiresAt })
        }
      }
      if (status.state === "gone" || status.state === "stopped") break
    }
    await clock.sleep(5000)
  }
  throw new Error("Cloud restarted and could not recover a running VM for this setup. Retry setup.")
}
