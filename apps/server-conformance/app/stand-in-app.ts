import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

import type { UpdateInfo } from "@codevisor/api"
import type { CodevisorServerUpdater } from "@codevisor/server/src/server-context-types.js"

import { parsed, portOf } from "./reading.js"

const LOOK_MS = 20

export interface StandInApp {
  readonly buildNumber: number | undefined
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

  const feed = createServer((_request, response) => {
    updater.check({ channel: "stable", force: true }).then(
      (info) => {
        response.end(appcast(info))
      },
      () => response.writeHead(500).end()
    )
  })
  await new Promise<void>((resolve) => feed.listen(0, "127.0.0.1", resolve))
  writeFileSync(
    join(dataDirectory, "app-update-feed"),
    `http://127.0.0.1:${portOf(feed)}/appcast.xml`
  )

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
    buildNumber: installed?.currentBuildNumber,
    settings: { appHosted: true, requestPath },
    quit: async () => {
      clearInterval(watching)
      feed.closeAllConnections()
      await new Promise((resolve) => feed.close(resolve))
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

const appcast = (info: UpdateInfo): string => `<rss><channel><item>
  <sparkle:shortVersionString>${info.latestVersion}</sparkle:shortVersionString>
  <sparkle:version>${info.latestBuildNumber ?? 1}</sparkle:version>
  <enclosure url="http://127.0.0.1/update.zip" length="1"/>
</item></channel></rss>`
