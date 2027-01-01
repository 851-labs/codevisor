import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { UpdateInfo } from "@codevisor/api"
import type { CodevisorServerUpdater } from "@codevisor/server/src/server-context-types.js"

import { parsed } from "./reading.js"
import { offered, openStandInUpdater } from "./stand-in-updater.js"

const LOOK_MS = 20
const NEXT_BUILD = 2

export interface StandInApp {
  readonly buildNumber: number
  readonly settings: Readonly<Record<string, unknown>>
  readonly quit: () => Promise<void>
}

export const openStandInApp = async (
  updater: CodevisorServerUpdater,
  dataDirectory: string,
  folder: string
): Promise<StandInApp> => {
  mkdirSync(dataDirectory, { recursive: true })
  const requestPath = join(folder, "update-request.json")
  const statusPath = join(dataDirectory, "app-update-status.json")
  const report = (state: unknown): void => writeFileSync(statusPath, JSON.stringify(state))

  const program = await openStandInUpdater(folder, async () => {
    const info = await updater.check({ channel: "stable", force: true })
    return info.updateAvailable
      ? offered("offered", info.latestVersion, info.latestBuildNumber ?? NEXT_BUILD)
      : { state: "up_to_date", staged: "" }
  })

  let reported = ""
  const reportProgress = (info: UpdateInfo): void => {
    const latest = JSON.stringify(info.lastApply)
    if (latest === undefined || latest === reported) return
    reported = latest
    report(info.lastApply)
  }

  const reportOutcome = (state: unknown): void => {
    report(state)
    reported = ""
  }

  const watching = setInterval(() => {
    updater.check({ channel: "stable" }).then(reportProgress, () => undefined)
    if (!existsSync(requestPath)) return
    const { version } = parsed<{
      readonly version: string
    }>(readFileSync(requestPath, "utf8"))
    rmSync(requestPath)
    void takeUpdate(updater, version).then(reportOutcome)
  }, LOOK_MS)

  const installed = await updater.check({ channel: "stable" }).catch(() => undefined)
  return {
    buildNumber: installed?.currentBuildNumber ?? NEXT_BUILD - 1,
    settings: { appHosted: true, requestPath, ...program.settings },
    quit: async () => {
      clearInterval(watching)
      await program.quit()
    }
  }
}

const takeUpdate = async (updater: CodevisorServerUpdater, targetVersion: string) => {
  try {
    await updater.apply({ channel: "stable" })
    return { state: "installing", targetVersion, at: soon() }
  } catch (cause) {
    return {
      state: "failed",
      message: cause instanceof Error ? cause.message : String(cause),
      at: soon()
    }
  }
}

const soon = (): string => new Date(Date.now() + 1).toISOString()
