import type { UpdateApplyState } from "@codevisor/api"
import { readGuardedOutcome, type GuardedOutcome, type ServerRelease } from "@codevisor/updater"

const MESSAGES: Record<GuardedOutcome["kind"], string> = {
  cameBack:
    "The last update did not work on this machine, so the version before it is back. It updates again when a newer version is out.",
  neverInstalled: "The last update could not be installed. Nothing has changed."
}

export const guardedFailure = (
  dataDir: string,
  currentBuild: number | undefined
): UpdateApplyState | undefined => {
  const outcome = readGuardedOutcome(dataDir)
  if (outcome === undefined || currentBuild === undefined) return undefined
  if (outcome.build <= currentBuild) return undefined
  return { state: "failed", message: MESSAGES[outcome.kind], at: outcome.at }
}

export const isRuledOut = (dataDir: string, release: ServerRelease): boolean => {
  const outcome = readGuardedOutcome(dataDir)
  return outcome?.kind === "cameBack" && outcome.build === release.buildNumber
}
