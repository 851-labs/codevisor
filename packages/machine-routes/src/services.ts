import type { FileService } from "@codevisor/files"
import type { OwnedBranch } from "@codevisor/git-hosts"
import type { TerminalManagerService } from "@codevisor/terminal"
import type { CheckoutService } from "@codevisor/worktrees"

import type { MachineStatsSampler } from "./machine-stats.js"

export interface MachineRouteServices {
  readonly files: FileService
  readonly checkouts: CheckoutService
  readonly terminal: TerminalManagerService
  readonly machineStats?: MachineStatsSampler
  readonly sessionCwd: (sessionId: string) => Promise<string | undefined>
  readonly ownedBranch: (folder: string) => Promise<OwnedBranch | undefined>
}
