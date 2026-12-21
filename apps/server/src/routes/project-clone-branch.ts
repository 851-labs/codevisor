import type { ProjectWorktreeBase } from "@codevisor/api"
import { availableFolderName, type CheckoutService } from "@codevisor/worktrees"

import type { CodevisorServerConfig } from "../server-context.js"
import { worktreeBranchName } from "./project-worktree-create.js"

export interface NewCloneBranch {
  readonly worktreeBase: ProjectWorktreeBase | undefined
  readonly worktreeNameStyle: CodevisorServerConfig["worktreeNameStyle"]
  readonly environment: NodeJS.ProcessEnv
}

export const startCloneOnNewBranch = async (
  checkouts: CheckoutService,
  folderPath: string,
  { worktreeBase, worktreeNameStyle, environment }: NewCloneBranch
): Promise<void> => {
  const taken = new Set([
    ...(await checkouts.listCodevisorWorktreeBranchNames(folderPath, environment)),
    ...(await checkouts.listRemoteCodevisorBranchNames(folderPath, environment))
  ])
  const startPoint = await checkouts.worktreeStartPoint(folderPath, worktreeBase, environment)
  const branch = worktreeBranchName(availableFolderName({ style: worktreeNameStyle }, taken))
  await checkouts.checkoutNewBranch(folderPath, branch, startPoint, environment)
}
