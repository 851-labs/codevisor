import type {
  HarnessDefinition,
  HarnessUpdateSource,
  InstallOrigin
} from "@codevisor/agent-runtime"
import type { Harness, HarnessUpdateInfo } from "@codevisor/api"
import {
  checkBrewLatest,
  checkGithubLatest,
  checkNpmLatest,
  checkPypiLatest,
  checkReleaseChannelLatest,
  detectBrewPackage,
  detectInstallOrigin,
  isNewerVersion,
  parseAppcast,
  selectLatestAppcastItem,
  type LatestVersionResult
} from "@codevisor/updater"

import type { HarnessLifecycleCore } from "./harness-lifecycle-core.js"
import { appBundlePath, run } from "./harness-lifecycle-support.js"
import type { HarnessUpdateCheckOutcome } from "./harness-lifecycle-types.js"
import { configuredReleaseChannel } from "./harness-release-channel.js"

const UPDATE_VERIFICATION_TIMEOUT_MS = 2 * 60_000
const UPDATE_VERIFICATION_POLL_INTERVAL_MS = 500

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

const meaningfullyChanged = (
  previous: HarnessUpdateInfo | undefined,
  next: HarnessUpdateInfo
): boolean =>
  previous === undefined ||
  previous.updateAvailable !== next.updateAvailable ||
  previous.latestVersion !== next.latestVersion ||
  previous.installedVersion !== next.installedVersion

const majorVersion = (version: string | undefined): number =>
  Number(version?.match(/^v?(\d+)/)?.[1] ?? 0)

export const withMajorNotes = (
  definition: HarnessDefinition | undefined,
  info: HarnessUpdateInfo
): HarnessUpdateInfo => {
  const notes = definition?.update?.majorNotes
  return notes !== undefined &&
    info.updateAvailable &&
    majorVersion(info.latestVersion) > majorVersion(info.installedVersion)
    ? { ...info, notes }
    : info
}

export const matchSource = (
  definition: HarnessDefinition,
  origin: InstallOrigin
): HarnessUpdateSource | undefined => {
  const sources = definition.update?.sources ?? []
  return sources.find((source) => source.when === origin) ?? sources.find((s) => s.when === "any")
}

export const makeHarnessUpdateDetection = (core: HarnessLifecycleCore) => {
  const {
    arch,
    checkCacheMs,
    checkState,
    config,
    emit,
    fetchImpl,
    loadStates,
    now,
    platform,
    readBundleShortVersion
  } = core

  const detectedBrewFormula = (binaryPath: string | undefined): string | undefined => {
    if (binaryPath === undefined) return undefined
    return detectBrewPackage(
      binaryPath,
      config.realpath === undefined ? {} : { realpath: config.realpath }
    )?.formula
  }

  const checkSource = async (
    source: HarnessUpdateSource,
    binaryPath?: string
  ): Promise<LatestVersionResult> => {
    switch (source.check.kind) {
      case "npm":
        return checkNpmLatest(source.check.packageName, source.check.distTag ?? "latest", fetchImpl)
      case "pypi":
        return checkPypiLatest(source.check.packageName, fetchImpl)
      case "brew": {
        const formula = source.check.formula ?? detectedBrewFormula(binaryPath)
        if (formula === undefined) return {}
        return checkBrewLatest(formula, fetchImpl)
      }
      case "github":
        return checkGithubLatest(source.check.repo, fetchImpl)
      case "releaseChannel":
        return checkReleaseChannelLatest(
          source.check.baseUrl,
          configuredReleaseChannel(source.check, config.home),
          fetchImpl
        )
      default: {
        const url =
          arch === "x64" && source.check.appcastUrlX64 !== undefined
            ? source.check.appcastUrlX64
            : source.check.appcastUrl
        try {
          const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) })
          if (!response.ok) return {}
          const item = selectLatestAppcastItem(parseAppcast(await response.text()))
          return item?.shortVersion === undefined
            ? {}
            : { channel: "app", latestVersion: item.shortVersion }
        } catch {
          return {}
        }
      }
    }
  }

  const checkHarness = async (
    definition: HarnessDefinition,
    harness: Harness
  ): Promise<HarnessUpdateCheckOutcome | undefined> => {
    const path = harness.readiness.path
    if (harness.readiness.state !== "ready" || path === undefined) return undefined
    const origin = detectInstallOrigin(path, {
      ...(config.home === undefined ? {} : { home: config.home }),
      ...(config.realpath === undefined ? {} : { realpath: config.realpath })
    })
    const source = matchSource(definition, origin)
    if (source === undefined) return undefined
    let installedVersion = harness.readiness.version
    if (source.apply.kind === "appBundleSwap") {
      if (platform !== "darwin") return undefined
      const bundle = source.apply.bundlePath ?? appBundlePath(path)
      if (bundle === undefined) return undefined
      installedVersion = await readBundleShortVersion(bundle)
    }
    const latest = await checkSource(source, path)
    const updateAvailable =
      installedVersion !== undefined &&
      latest.latestVersion !== undefined &&
      isNewerVersion(latest.latestVersion, installedVersion)
    const info: HarnessUpdateInfo = withMajorNotes(definition, {
      updateAvailable,
      installOrigin: origin,
      source: source.check.kind,
      checkedAt: new Date(now()).toISOString(),
      ...(installedVersion === undefined ? {} : { installedVersion }),
      ...(latest.latestVersion === undefined ? {} : { latestVersion: latest.latestVersion }),
      ...(latest.channel === undefined ? {} : { channel: latest.channel })
    })
    return { harnessId: definition.id, info }
  }

  const newestVersion = async (definition: HarnessDefinition): Promise<string | undefined> => {
    const source = matchSource(definition, "unknown") ?? definition.update?.sources[0]
    if (source === undefined) return undefined
    return (await checkSource(source)).latestVersion
  }

  const noticeNewestVersion = async (harnessId: string): Promise<void> => {
    const definition = config.agents.catalog.find((candidate) => candidate.id === harnessId)
    if (definition === undefined) return
    const version = await newestVersion(definition).catch(() => undefined)
    if (core.failedInstalls.noticeVersion(harnessId, version) === "same") return
    core.allowInstall(harnessId)
  }

  const noticeNewestVersions = async (
    harnessIds: ReadonlySet<string> | undefined
  ): Promise<void> => {
    const failed = await core.failedInstalls.loaded
    const asked = [...failed.keys()].filter((id) => harnessIds?.has(id) !== false)
    await Promise.all(asked.map(noticeNewestVersion))
  }

  const runChecks = async (
    harnessIds: ReadonlySet<string> | undefined
  ): Promise<ReadonlyArray<HarnessUpdateCheckOutcome>> => {
    const current = await loadStates()
    const definitions = config.agents.catalog.filter(
      (definition) =>
        definition.update !== undefined &&
        (harnessIds === undefined || harnessIds.has(definition.id))
    )
    await run(
      config.agents.refreshHarnessVersions(definitions.map((definition) => definition.id))
    ).catch(() => undefined)
    const harnesses = await run(config.agents.discoverHarnesses)
    const outcomes: Array<HarnessUpdateCheckOutcome> = []
    await Promise.all(
      definitions.map(async (definition) => {
        const harness = harnesses.find((candidate) => candidate.id === definition.id)
        if (harness === undefined) return
        try {
          const outcome = await checkHarness(definition, harness)
          if (outcome === undefined) return
          outcomes.push(outcome)
          const previous = current.get(outcome.harnessId)
          current.set(outcome.harnessId, outcome.info)
          await run(
            config.db.setHarnessUpdateState({
              harnessId: outcome.harnessId,
              info: outcome.info
            })
          ).catch(() => undefined)
          if (meaningfullyChanged(previous, outcome.info)) {
            emit({
              kind: "harness.lifecycle.updated",
              payload: { harnessId: outcome.harnessId, updateInfo: outcome.info },
              subjectId: outcome.harnessId
            })
          }
        } catch {}
      })
    )
    await noticeNewestVersions(harnessIds)
    return outcomes
  }

  const checkForUpdates = async (
    force = false,
    harnessIds?: ReadonlyArray<string>
  ): Promise<ReadonlyArray<HarnessUpdateCheckOutcome>> => {
    if (checkState.inFlight !== undefined) return checkState.inFlight
    if (!force && now() - checkState.lastCheckAt < checkCacheMs) return []
    if (harnessIds !== undefined) return runChecks(new Set(harnessIds))
    checkState.inFlight = runChecks(undefined)
      .then((outcomes) => {
        checkState.lastCheckAt = now()
        return outcomes
      })
      .finally(() => {
        checkState.inFlight = undefined
      })
    return checkState.inFlight
  }

  const checkForUpdatesFresh = async (): Promise<void> => {
    const previous = checkState.inFlight
    if (previous !== undefined) await previous.catch(() => undefined)
    checkState.lastCheckAt = 0
    await checkForUpdates(true).catch(() => undefined)
  }

  const waitForInstalledTarget = async (
    harnessId: string,
    targetVersion: string
  ): Promise<string> => {
    const deadline = Date.now() + UPDATE_VERIFICATION_TIMEOUT_MS
    let observedVersion: string | undefined
    while (true) {
      await run(config.agents.refreshEnvironment).catch(() => undefined)
      await run(config.agents.refreshHarnessVersions([harnessId])).catch(() => undefined)
      const harness = (await run(config.agents.discoverHarnesses).catch(() => [])).find(
        (candidate) => candidate.id === harnessId
      )
      observedVersion = harness?.readiness.version
      if (observedVersion !== undefined && !isNewerVersion(targetVersion, observedVersion)) {
        return observedVersion
      }
      if (Date.now() >= deadline) {
        const observed = observedVersion === undefined ? "unknown" : observedVersion
        throw new Error(
          `Updater exited successfully, but ${harnessId} is still ${observed}; expected ${targetVersion}`
        )
      }
      await delay(UPDATE_VERIFICATION_POLL_INTERVAL_MS)
    }
  }

  const recordVerifiedInstalledVersion = async (
    harnessId: string,
    installedVersion: string
  ): Promise<void> => {
    const current = await loadStates()
    const previous = current.get(harnessId)
    if (previous === undefined) return
    const info: HarnessUpdateInfo = {
      ...previous,
      installedVersion,
      updateAvailable:
        previous.latestVersion !== undefined &&
        isNewerVersion(previous.latestVersion, installedVersion),
      checkedAt: new Date(now()).toISOString()
    }
    current.set(harnessId, info)
    await run(config.db.setHarnessUpdateState({ harnessId, info })).catch(() => undefined)
    if (meaningfullyChanged(previous, info)) {
      emit({
        kind: "harness.lifecycle.updated",
        payload: { harnessId, updateInfo: info },
        subjectId: harnessId
      })
    }
  }

  return {
    checkForUpdates,
    checkForUpdatesFresh,
    checkSource,
    noticeNewestVersion,
    recordVerifiedInstalledVersion,
    waitForInstalledTarget
  }
}

export type HarnessUpdateDetection = ReturnType<typeof makeHarnessUpdateDetection>
