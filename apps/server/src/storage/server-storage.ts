import { setTimeout as delay } from "node:timers/promises"

import { worktreesRoot } from "@codevisor/db"
import { listStorageDisks, recoverStorage, runCopyJob } from "@codevisor/worktrees"

import type { PausedTurnStore } from "../paused-turns.js"
import type { RestartCoordinator } from "../restart-drain.js"
import { isAnyProjectSettingUp } from "../routes/project-clone.js"
import type { CodevisorServerConfig, CodevisorServerServices } from "../server-context-types.js"
import type { UpdateRun } from "../update-run.js"
import { makeStorageFiles } from "./storage-files.js"
import { makeFileStorageJournal, makeMemoryStorageJournal } from "./storage-journal.js"
import { makeStorageMover, type StorageMover } from "./storage-mover.js"

export interface ServerStorageDeps {
  readonly services: Pick<CodevisorServerServices, "whileRunnerStopped">
  readonly config: Pick<CodevisorServerConfig, "storageMovePath">
  readonly restart: RestartCoordinator
  readonly updateRun: Pick<UpdateRun, "state">
  readonly pausedTurns: PausedTurnStore
}

export const startServerStorage = (deps: ServerStorageDeps): StorageMover => {
  const root = worktreesRoot()
  const { restart, updateRun, pausedTurns } = deps
  const journalPath = deps.config.storageMovePath
  const mover = makeStorageMover({
    root,
    files: makeStorageFiles(root, runCopyJob),
    journal:
      journalPath === undefined ? makeMemoryStorageJournal() : makeFileStorageJournal(journalPath),
    disks: () => listStorageDisks(root),
    restart,
    whileRunnerStopped: deps.services.whileRunnerStopped ?? ((work) => work()),
    explainPause: (move) => pausedTurns.add(pausedTurns.read().map((turn) => ({ ...turn, move }))),
    untilQuiet: async (signal) => {
      while (isBusy(restart, updateRun)) await delay(quietPollMs, undefined, { signal })
    },
    log: (line) => console.log(line)
  })
  mover.resume()
  return mover
}

export const recoverInterruptedMove = (journalPath: string): Promise<void> =>
  recoverStorage(worktreesRoot(), makeFileStorageJournal(journalPath).read()?.destination)

const quietPollMs = 500

const isBusy = (restart: RestartCoordinator, updateRun: Pick<UpdateRun, "state">): boolean =>
  restart.isActive() || updateRun.state().state !== "idle" || isAnyProjectSettingUp()
