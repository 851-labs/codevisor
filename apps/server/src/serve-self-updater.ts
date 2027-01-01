import { spawn } from "node:child_process"
import { createWriteStream, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"

import type { UpdateApplyState, UpdateInfo } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import {
  channelFromSyncedValue,
  explainDiskFull,
  guardIn,
  handToGuard,
  planRestart,
  replaceRuntime,
  resolveInstallRoot,
  serverUpdateCache,
  stageRuntime,
  DEFAULT_GITHUB_REPOSITORY,
  DEFAULT_LEGACY_RELEASE_BASE_URL,
  DEFAULT_SPARKLE_FEED_URL,
  fetchLatestServerRelease,
  fetchLatestSparkleRelease,
  isNewerRelease,
  parseSha256,
  readAppUpdateApplyState,
  readMachineUpdateChannel,
  readMachineUpdateFeedURL,
  sha256File
} from "@codevisor/updater"
import type {
  GuardedUpdate,
  ServerRelease,
  ServerUpdateChannel,
  ServerUpdatePrune
} from "@codevisor/updater"
import { Effect } from "effect"

import { processShutdown } from "./infra/shutdown-hooks.js"
import { failedApply, handOffToHostApp, latestApplyState } from "./serve-app-handoff.js"
import { SERVER_PROCESS_TITLE, SERVER_UPDATE_CHECK_TTL_MS } from "./serve-boot.js"
import { guardedFailure, isRuledOut } from "./serve-update-guard.js"
import type { CodevisorServerUpdater } from "./server.js"
import { windowsRelease, windowsReleaseDirectory, windowsTarget } from "./windows-release.js"
import { installWindowsUpdate, startWindowsUpdate, windowsGuard } from "./windows-update.js"

const APP_UPDATE_HANDOFF_EXIT_CODE = 85

type StagedRelease =
  | { readonly kind: "ready"; readonly runtimeRoot: string }
  | ({ readonly kind: "guarded" } & Pick<GuardedUpdate, "guard" | "installRoot" | "pointer">)

const startDetachedHandoff = (
  command: string,
  args: ReadonlyArray<string>,
  detached: boolean
): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { detached, stdio: "ignore" })
    child.unref()
    child.on("error", (cause) =>
      reject(new Error(`Could not hand the update off to ${command}: ${cause.message}`))
    )
    child.once("spawn", () => resolve())
  })

const appHosted = (): boolean =>
  process.env.CODEVISOR_APP_HOSTED === "1" || process.env.HERDMAN_APP_HOSTED === "1"

const GITHUB_RELEASE_REPOSITORY =
  process.env.CODEVISOR_GITHUB_REPOSITORY ?? DEFAULT_GITHUB_REPOSITORY

const LEGACY_RELEASE_BASE_URL =
  process.env.CODEVISOR_LEGACY_RELEASE_BASE_URL ??
  process.env.CODEVISOR_RELEASE_BASE_URL ??
  process.env.HERDMAN_RELEASE_BASE_URL ??
  DEFAULT_LEGACY_RELEASE_BASE_URL

const releasePlatform = () => {
  if (process.platform === "darwin") return "darwin"
  if (process.platform === "linux") return "linux"
  return undefined
}

const releaseArch = () => {
  if (process.arch === "arm64") return "arm64"
  if (process.arch === "x64") return "x64"
  return undefined
}

const releaseTarget = (): string | undefined => {
  if (process.platform === "win32" && process.arch === "x64") return windowsTarget
  const platform = releasePlatform()
  const arch = releaseArch()
  return platform !== undefined && arch !== undefined ? `${platform}-${arch}` : undefined
}

export const makeSelfUpdater = (options: {
  readonly currentVersion: string
  readonly currentBuildNumber?: number | undefined
  readonly db: CodevisorDatabaseService
  readonly dataDir: string
  readonly databasePath: string
  readonly serveArgs: ReadonlyArray<string>
  readonly fetch?: typeof globalThis.fetch | undefined
}): CodevisorServerUpdater => {
  const cached = new Map<
    ServerUpdateChannel,
    {
      readonly at: number
      readonly info: UpdateInfo
      readonly release: ServerRelease | undefined
    }
  >()

  const download = options.fetch ?? globalThis.fetch
  const updates = serverUpdateCache({
    dataDir: options.dataDir,
    runningEntrypoint: process.argv[1]
  })
  void reportPrune(updates.prune([]))

  const syncedChannel = async (): Promise<ServerUpdateChannel | undefined> => {
    const entries = await Effect.runPromise(options.db.getSyncEntries("settings")).catch(
      () => undefined
    )
    const entry = entries?.find((item) => item.key === "updateChannel" && item.deleted !== true)
    return channelFromSyncedValue(entry?.value)
  }
  const resolveChannel = async (requested: ServerUpdateChannel): Promise<ServerUpdateChannel> => {
    let fileChannel: ServerUpdateChannel | undefined
    if (appHosted()) fileChannel = readMachineUpdateChannel(options.dataDir)
    return fileChannel ?? (await syncedChannel()) ?? requested
  }

  let lastFailure: UpdateApplyState | undefined = appHosted()
    ? undefined
    : guardedFailure(options.dataDir, options.currentBuildNumber)

  const withApplyState = (info: UpdateInfo): UpdateInfo => {
    const reported = appHosted() ? readAppUpdateApplyState(options.dataDir) : undefined
    const lastApply = latestApplyState(reported, lastFailure)
    return lastApply === undefined ? info : { ...info, lastApply }
  }

  const fetchManifestRelease = (
    channel: ServerUpdateChannel,
    target: string
  ): Promise<ServerRelease | undefined> =>
    fetchLatestServerRelease({
      channel,
      repository: GITHUB_RELEASE_REPOSITORY,
      legacyBaseURL: LEGACY_RELEASE_BASE_URL,
      target,
      currentBuild: options.currentBuildNumber,
      fetch: options.fetch
    })

  const resolveRelease = async (
    channel: ServerUpdateChannel
  ): Promise<ServerRelease | undefined> => {
    const target = releaseTarget()
    if (target === undefined) return undefined
    if (appHosted()) {
      const release = await fetchLatestSparkleRelease({
        feedURL: readMachineUpdateFeedURL(options.dataDir) ?? DEFAULT_SPARKLE_FEED_URL,
        channel,
        fetch: options.fetch
      }).catch(() => undefined)
      if (release !== undefined) return release
    }
    const release = await fetchManifestRelease(channel, target)
    if (target === windowsTarget && release && !windowsRelease(release)) return undefined
    return release
  }

  const check = async (checkOptions?: {
    readonly force?: boolean
    readonly channel?: ServerUpdateChannel
  }): Promise<UpdateInfo> => {
    const channel = await resolveChannel(checkOptions?.channel ?? "stable")
    const hit = cached.get(channel)
    if (
      checkOptions?.force !== true &&
      hit !== undefined &&
      Date.now() - hit.at < SERVER_UPDATE_CHECK_TTL_MS
    ) {
      return withApplyState(hit.info)
    }
    let release: ServerRelease | undefined
    try {
      release = await resolveRelease(channel)
    } catch {}
    const info: UpdateInfo = {
      currentVersion: options.currentVersion,
      latestVersion: release?.version ?? options.currentVersion,
      updateAvailable:
        release !== undefined &&
        !isRuledOut(options.dataDir, release) &&
        isNewerRelease(release, {
          version: options.currentVersion,
          buildNumber: options.currentBuildNumber
        }),
      channel,
      checkedAt: new Date().toISOString(),
      migrationState: "idle",
      ...(options.currentBuildNumber === undefined
        ? {}
        : { currentBuildNumber: options.currentBuildNumber }),
      ...(release?.buildNumber === undefined ? {} : { latestBuildNumber: release.buildNumber })
    }
    await Effect.runPromise(options.db.setUpdateInfo(info)).catch(() => undefined)
    cached.set(channel, { at: Date.now(), info, release })
    return withApplyState(info)
  }

  let applying: Promise<void> | undefined

  const apply = (applyOptions?: { readonly channel?: ServerUpdateChannel }): Promise<void> => {
    applying ??= applyOnce(applyOptions)
    return applying
  }

  const applyOnce = async (applyOptions?: {
    readonly channel?: ServerUpdateChannel
  }): Promise<void> => {
    lastFailure = undefined
    try {
      const restarting = await applyRelease(applyOptions)
      if (!restarting) applying = undefined
    } catch (cause) {
      applying = undefined
      lastFailure = failedApply(cause)
      throw cause
    }
  }

  const applyRelease = async (applyOptions?: {
    readonly channel?: ServerUpdateChannel
  }): Promise<boolean> => {
    const channel = await resolveChannel(applyOptions?.channel ?? "stable")
    const info = await check({ channel })
    if (!info.updateAvailable) return false

    if (appHosted()) {
      await handOffToApp(info.latestVersion)
      return false
    }

    const target = requireReleaseTarget()
    const release = await releaseFor(channel, target, info.latestVersion)
    const installRoot = target === windowsTarget ? undefined : resolveInstallRoot(process.argv[1])
    const staged = await stageRelease(release, target, installRoot)
    if (staged.kind === "guarded") await leaveToGuard(release, staged)
    else await restartInto(release.version, staged.runtimeRoot, installRoot)
    return true
  }

  const handOffToApp = async (version: string): Promise<void> => {
    console.log("Handing update off to the host macOS app")
    const requestPath = process.env.CODEVISOR_APP_UPDATE_REQUEST_PATH
    if (requestPath !== undefined && requestPath.length > 0) {
      await handOffToHostApp({ requestPath, dataDir: options.dataDir, version })
      return
    }
    setTimeout(() => void processShutdown.exit(APP_UPDATE_HANDOFF_EXIT_CODE), 300)
  }

  const releaseFor = async (
    channel: ServerUpdateChannel,
    target: string,
    version: string
  ): Promise<ServerRelease> => {
    let release = cached.get(channel)?.release
    if (release === undefined || release.version !== version) {
      release = await fetchManifestRelease(channel, target)
    }
    if (release === undefined || release.version !== version) {
      throw new Error(`Release assets for Codevisor server ${version} are unavailable`)
    }
    return release
  }

  const stageRelease = async (
    release: ServerRelease,
    target: string,
    installRoot: string | undefined
  ): Promise<StagedRelease> => {
    if (target === windowsTarget && !windowsRelease(release))
      throw new Error(
        "The Windows server release is missing its build number or verified download links"
      )
    const key =
      target === windowsTarget ? windowsReleaseDirectory(release.buildNumber) : release.version
    await reportPrune(updates.prune([key]))
    try {
      return await installRelease(release, target, installRoot, updates.versionDirectory(key))
    } catch (cause) {
      await reportPrune(updates.discard(key))
      throw explainDiskFull(cause, updates.directory)
    }
  }

  const installRelease = async (
    release: ServerRelease,
    target: string,
    installRoot: string | undefined,
    updateDir: string
  ): Promise<StagedRelease> => {
    const archivePath = join(updateDir, `codevisor-server-${target}.tar.gz`)
    mkdirSync(updateDir, { recursive: true })
    await downloadArchive(release, archivePath)
    await verifyChecksum(release, archivePath)
    if (target === windowsTarget) {
      const root = await installWindowsUpdate(updateDir, archivePath, release.buildNumber)
      return (
        windowsGuard(root, options.dataDir, process.argv[1], options.currentBuildNumber) ??
        ready(root)
      )
    }
    if (installRoot === undefined)
      return ready(await extractRuntime(archivePath, join(updateDir, "runtime")))

    const next = await stageRuntime({
      installRoot,
      extract: (destination) => extractArchive(archivePath, destination)
    })
    await reportPrune(updates.discard(release.version))
    const guard = guardIn(next)
    if (guard !== undefined) return { kind: "guarded", guard, installRoot }
    replaceRuntime(installRoot)
    return ready(installRoot)
  }

  const downloadArchive = async (release: ServerRelease, archivePath: string): Promise<void> => {
    const url = release.archiveURL
    console.log(`Downloading Codevisor server ${release.version}`)
    const response = await download(url, { signal: AbortSignal.timeout(300_000) })
    if (!response.ok || response.body === null) {
      throw new Error(`Failed to download the server update: HTTP ${response.status}`)
    }
    await ensureRoomFor(response, response.body)
    await pipeline(response.body, createWriteStream(archivePath))
  }

  const ensureRoomFor = async (response: Response, body: ReadableStream): Promise<void> => {
    try {
      await updates.ensureRoomFor(contentLength(response))
    } catch (cause) {
      await body.cancel().catch(() => undefined)
      throw cause
    }
  }

  const verifyChecksum = async (release: ServerRelease, archivePath: string): Promise<void> => {
    if (release.checksumURL === undefined) return

    const checksumResponse = await download(release.checksumURL, {
      signal: AbortSignal.timeout(30_000)
    })
    if (!checksumResponse.ok) {
      throw new Error(`Failed to download the update checksum: HTTP ${checksumResponse.status}`)
    }
    const expected = parseSha256(await checksumResponse.text())
    if (expected === undefined) {
      throw new Error("Invalid SHA-256 checksum for the server update")
    }
    const actual = await sha256File(archivePath)
    if (actual !== expected) {
      throw new Error(
        `Checksum mismatch for the server update: expected ${expected}, got ${actual}`
      )
    }
  }

  const leaveToGuard = async (
    release: ServerRelease,
    staged: Extract<StagedRelease, { kind: "guarded" }>
  ): Promise<void> => {
    if (release.buildNumber === undefined || options.currentBuildNumber === undefined)
      throw new Error("This update needs the build numbers of both versions")
    await handToGuard({
      ...staged,
      dataDir: options.dataDir,
      databasePath: options.databasePath,
      oldBuild: options.currentBuildNumber,
      newBuild: release.buildNumber,
      restart: planRestart(process.env, process.geteuid?.() ?? 0),
      serveArgs: options.serveArgs
    })
    console.log(`Leaving Codevisor server ${release.version} to the update guard`)
    setTimeout(() => void processShutdown.exit(0), 300)
  }

  const restartInto = async (
    version: string,
    runtimeRoot: string,
    installRoot: string | undefined
  ): Promise<void> => {
    console.log(`Restarting into Codevisor server ${version}`)
    if (process.platform === "win32") {
      await startWindowsUpdate(runtimeRoot, options.dataDir, options.serveArgs)
      setTimeout(() => void processShutdown.exit(0), 300)
      return
    }
    const plan = planRestart(process.env, process.geteuid?.() ?? 0)
    if (plan.kind === "systemd" && installRoot !== undefined) {
      const managerArgs = plan.userManager ? ["--user"] : []
      await startDetachedHandoff(
        "systemctl",
        [...managerArgs, "restart", "--no-block", plan.unit],
        false
      )
      setTimeout(() => void processShutdown.exit(0), 10_000).unref()
      return
    }

    await startDetachedHandoff(
      "/bin/bash",
      [
        "-c",
        `sleep 1; exec -a ${SERVER_PROCESS_TITLE} "$@"`,
        "bash",
        join(runtimeRoot, "bin", "node"),
        join(runtimeRoot, "main.js"),
        "serve",
        ...options.serveArgs
      ],
      true
    )
    setTimeout(() => void processShutdown.exit(0), 300)
  }

  return { check, apply }
}

const ready = (runtimeRoot: string): StagedRelease => ({ kind: "ready", runtimeRoot })

const requireReleaseTarget = (): string => {
  const target = releaseTarget()
  if (target === undefined) {
    throw new Error(`Self-update is not supported on ${process.platform}/${process.arch}`)
  }
  return target
}

const extractRuntime = async (archivePath: string, runtimeDir: string): Promise<string> => {
  mkdirSync(runtimeDir, { recursive: true })
  await extractArchive(archivePath, runtimeDir)
  if (!existsSync(join(runtimeDir, "main.js")) || !existsSync(join(runtimeDir, "bin", "node"))) {
    throw new Error(`Downloaded runtime at ${runtimeDir} is incomplete`)
  }
  return runtimeDir
}

const extractArchive = (archivePath: string, destination: string): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const untar = spawn("tar", ["-xzf", archivePath, "-C", destination], { stdio: "ignore" })
    untar.once("error", reject)
    untar.once("exit", (code) => {
      if (code === 0) resolve()
      else reject(new Error(`tar exited with ${code}`))
    })
  })

const contentLength = (response: Response): number | undefined => {
  const bytes = Number(response.headers.get("content-length"))
  return Number.isFinite(bytes) && bytes > 0 ? bytes : undefined
}

const reportPrune = async (pruning: Promise<ServerUpdatePrune>): Promise<void> => {
  try {
    const prune = await pruning
    if (prune.removed.length > 0) {
      console.log(`Removed old Codevisor server updates: ${prune.removed.join(", ")}`)
    }
    for (const failure of prune.failures) {
      console.error(`Could not remove the server update ${failure.entry}: ${failure.message}`)
    }
  } catch (cause) {
    console.error(`Could not clean up Codevisor server updates: ${String(cause)}`)
  }
}
