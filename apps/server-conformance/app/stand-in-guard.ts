import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { CodevisorServerUpdater } from "@codevisor/server/src/server-context-types.js"

import { failed, offered, openStandInUpdater, type StandInUpdater } from "./stand-in-updater.js"

const NEXT_BUILD = 2

export interface StandInHost {
  readonly buildNumber: number
  readonly settings: Readonly<Record<string, unknown>>
  readonly letGo: () => void
  readonly quit: () => Promise<void>
}

export const installRuntime = (root: string, version: string): string => {
  mkdirSync(join(root, "bin"), { recursive: true })
  writeFileSync(join(root, "VERSION"), version)
  const program = join(root, "bin/codevisor-server")
  writeFileSync(program, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  return program
}

export const openStandInGuard = async (
  updater: CodevisorServerUpdater,
  folder: string
): Promise<StandInHost> => {
  const ending = Promise.withResolvers<void>()
  const release = async (state: string) => {
    const info = await updater.check({ channel: "stable", force: true })
    return info.updateAvailable
      ? offered(state, info.latestVersion, info.latestBuildNumber ?? NEXT_BUILD, "a made-up folder")
      : { state: "up_to_date", staged: "" }
  }
  const replace = async () => {
    await updater.apply({ channel: "stable" })
    await ending.promise
    return {}
  }
  const program: StandInUpdater = await openStandInUpdater(folder, ({ what }) => {
    if (what === "prepare") return replace().catch(() => failed("not_replaced"))
    return release(what === "fetch" ? "ready" : "offered")
  })
  const installed = await updater.check({ channel: "stable" }).catch(() => undefined)
  return {
    buildNumber: installed?.currentBuildNumber ?? NEXT_BUILD - 1,
    settings: { program: installRuntime(join(folder, "installed"), "1.0.0"), ...program.settings },
    letGo: ending.resolve,
    quit: program.quit
  }
}
