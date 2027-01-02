import type { SandboxProvider } from "@codevisor/sandboxes/core"

import { SandboxFailure } from "./errors.js"
import type { ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"

export class MachineOutOfSight extends SandboxFailure {
  constructor(
    message: string,
    readonly isInAnotherProject: boolean
  ) {
    super(409, message)
  }
}

export const withCertainStatus = (
  deps: Pick<ManagerDeps, "catalog">,
  provider: SandboxProvider,
  sandbox: StoredSandbox
): SandboxProvider => ({
  ...provider,
  status: async (providerMachineId) => {
    const status = await provider.status(providerMachineId)
    if (status.state !== "gone" || sandbox.accountId === undefined) return status

    const project = await deps.catalog.projectOf(sandbox.accountId)
    if (project === undefined || project.id === sandbox.madeIn) return status

    const { displayName } = provider.definition
    throw new MachineOutOfSight(
      `${displayName} doesn’t find ${sandbox.name} with the saved key, which is for the project “${project.name}”. If the sandbox was made in another project, save a key from there. It may still run.`,
      sandbox.madeIn !== undefined
    )
  }
})
