import type { Workspace } from "@codevisor/api"

import { SANDBOX_RESTORE_LABEL } from "../infra/sandbox-watch.js"
import { swallowError } from "../server-context.js"
import type { RouteContext } from "./route-context.js"
import type { SandboxesService } from "./sandboxes.js"

export const restoreSandboxWhenUnarchived = (
  route: RouteContext,
  workspace: Workspace,
  wasArchived: boolean
): void => {
  if (!wasArchived || workspace.isArchived) return
  const sandboxId = workspace.labels?.[SANDBOX_RESTORE_LABEL]
  const service = route.services.sandboxes
  if (sandboxId === undefined || service === undefined) return

  void restoreFrom(service, workspace, sandboxId).catch(swallowError)
}

const restoreFrom = async (
  service: SandboxesService,
  workspace: Workspace,
  sandboxId: string
): Promise<void> => {
  const here = (await service.sandboxes.list()).some((sandbox) => sandbox.id === sandboxId)
  if (here || service.cloud === undefined) return service.sandboxes.restore(workspace.id)
  return service.cloud.restore(workspace.id, sandboxId, workspace.name)
}
