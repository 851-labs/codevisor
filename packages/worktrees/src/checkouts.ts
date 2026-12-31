import { randomUUID } from "node:crypto"
import { existsSync, statSync } from "node:fs"
import { mkdir, readdir, rm } from "node:fs/promises"

import type { PullRequestHost } from "@codevisor/git-hosts"

import { checkoutChanges } from "./checkout-changes.js"
import { chooseCloneDestination } from "./clone-destination.js"
import { directorySize } from "./directory-size.js"
import { claimNamedFolder, removeEmptyDirectory } from "./folder-claims.js"
import { publishToRemote } from "./git-publish.js"
import { gitDiff, gitRefs } from "./git-review.js"
import {
  addWorktree,
  checkoutNewBranch,
  cloneRepository,
  gitBranchDiffTotals,
  gitCurrentBranch,
  gitHead,
  gitInstallation,
  gitRemoteUrl,
  isGitWorkTree,
  listCodevisorWorktreeBranchNames,
  listRemoteCodevisorBranchNames,
  probeRemote,
  releaseBranch,
  rollbackFailedWorktree
} from "./git.js"
import { listProjectGitBranches, worktreeStartPoint } from "./project-branches.js"
import { folderSetupSource, readEnvFiles, writeEnvFiles } from "./project-env-files.js"
import { checkoutPushedBranch, pushedBranch } from "./pushed-branch.js"
import { restoreSavedWork } from "./saved-work.js"
import { recordTurnStartSnapshot } from "./turn-start-snapshot.js"
import {
  deleteSnapshot,
  listSnapshotRefWorktreeIds,
  pruneWorktreeRegistrations,
  removeArchivedWorktreeFiles,
  restoreWorktree,
  snapshotWorktree
} from "./worktree-archive.js"
import { sweepWorktreeTrash, trashDirectory, type TrashedWorktree } from "./worktree-trash.js"

export interface TrashHandle {
  readonly purge: string
}

export const CHECKOUT_METHODS = [
  "addWorktree",
  "checkoutChanges",
  "checkoutNewBranch",
  "checkoutPushedBranch",
  "chooseCloneDestination",
  "claimNamedFolder",
  "cloneRepository",
  "createDirectory",
  "deleteSnapshot",
  "directoryNames",
  "directorySize",
  "existingDirectories",
  "existingPaths",
  "findPullRequest",
  "folderSetupSource",
  "gitBranchDiffTotals",
  "gitCurrentBranch",
  "gitDiff",
  "gitEnvironment",
  "gitHead",
  "gitInstallation",
  "gitRefs",
  "gitRemoteUrl",
  "isGitWorkTree",
  "listCodevisorWorktreeBranchNames",
  "listProjectGitBranches",
  "listRemoteCodevisorBranchNames",
  "listSnapshotRefWorktreeIds",
  "probeRemote",
  "pruneWorktreeRegistrations",
  "publishToRemote",
  "pushedBranch",
  "readEnvFiles",
  "recordTurnStartSnapshot",
  "releaseBranch",
  "removeArchivedWorktreeFiles",
  "removeDirectory",
  "removeEmptyDirectory",
  "restoreSavedWork",
  "restoreWorktree",
  "rollbackFailedWorktree",
  "snapshotWorktree",
  "sweepWorktreeTrash",
  "trashDirectory",
  "waitForPurge",
  "worktreeStartPoint",
  "writeEnvFiles"
] as const

export type CheckoutMethod = (typeof CHECKOUT_METHODS)[number]

const purges = new Map<string, Promise<void>>()

const handleFor = (trashed: TrashedWorktree): TrashHandle => {
  const purge = randomUUID()
  purges.set(purge, trashed.purged)
  void trashed.purged.finally(() => purges.delete(purge))
  return { purge }
}

export interface CheckoutMachine {
  readonly gitEnvironment: (directory?: string) => Promise<NodeJS.ProcessEnv>
  readonly findPullRequest: PullRequestHost["findPullRequest"]
}

const fixedCheckouts = {
  addWorktree,
  checkoutChanges,
  checkoutNewBranch,
  checkoutPushedBranch,
  chooseCloneDestination,
  claimNamedFolder,
  cloneRepository,
  createDirectory: async (path: string): Promise<void> => {
    await mkdir(path, { recursive: true })
  },
  deleteSnapshot,
  directoryNames: (path: string): Promise<ReadonlyArray<string>> => readdir(path).catch(() => []),
  directorySize,
  existingDirectories: async (paths: ReadonlyArray<string>): Promise<ReadonlyArray<string>> =>
    paths.filter(isDirectory),
  existingPaths: async (paths: ReadonlyArray<string>): Promise<ReadonlyArray<string>> =>
    paths.filter((path) => existsSync(path)),
  folderSetupSource,
  gitBranchDiffTotals,
  gitCurrentBranch,
  gitDiff,
  gitHead,
  gitInstallation,
  gitRefs,
  gitRemoteUrl,
  isGitWorkTree,
  listCodevisorWorktreeBranchNames,
  listProjectGitBranches,
  listRemoteCodevisorBranchNames,
  listSnapshotRefWorktreeIds,
  probeRemote,
  pruneWorktreeRegistrations,
  publishToRemote,
  pushedBranch,
  readEnvFiles,
  recordTurnStartSnapshot,
  releaseBranch,
  removeArchivedWorktreeFiles: async (
    ...args: Parameters<typeof removeArchivedWorktreeFiles>
  ): Promise<TrashHandle> => handleFor(await removeArchivedWorktreeFiles(...args)),
  removeDirectory: async (path: string): Promise<void> => {
    await rm(path, { force: true, recursive: true })
  },
  removeEmptyDirectory,
  restoreSavedWork,
  restoreWorktree,
  rollbackFailedWorktree,
  snapshotWorktree,
  sweepWorktreeTrash,
  trashDirectory: async (...args: Parameters<typeof trashDirectory>): Promise<TrashHandle> =>
    handleFor(await trashDirectory(...args)),
  waitForPurge: async (purge: string): Promise<void> => {
    await purges.get(purge)
  },
  worktreeStartPoint,
  writeEnvFiles
}

export const makeLocalCheckouts = (machine: CheckoutMachine) =>
  ({
    ...fixedCheckouts,
    gitEnvironment: machine.gitEnvironment,
    findPullRequest: machine.findPullRequest
  }) satisfies Record<CheckoutMethod, (...args: never[]) => Promise<unknown>>

export type CheckoutService = Readonly<ReturnType<typeof makeLocalCheckouts>>

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
