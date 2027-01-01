import type { Harness } from "@codevisor/api"
import { Effect } from "effect"

import { makeAgentRuntimeCore } from "./agent-runtime-core.js"
import { makeAgentSessionOperations } from "./agent-runtime-sessions.js"
import type { AgentRuntimeConfig, AgentRuntimeService } from "./agent-runtime-types.js"
import { newestAgentSessions } from "./agent-sessions.js"
import { sessionGuardFor } from "./bot-session-guard.js"
import { harnessCatalog } from "./harness-catalog.js"
import type { HarnessDefinition } from "./harness-definition-types.js"
import { readHarnessFingerprint } from "./harness-fingerprint.js"
import { inspectHarnessSession } from "./inspect-harness.js"
import { placeConfigValue } from "./model-selection.js"
import { adapterPromise, runtimeEffect, withoutEnv } from "./types.js"
import type { AgentSessionHandle, AgentSessionMetadata } from "./types.js"
import { unavailableUsageLimits } from "./usage-limits.js"

export * from "./types.js"
export { untrackedSteps, type InspectionSteps } from "./inspection-steps.js"
export * from "./attachments.js"
export * from "./diff-stats.js"
export * from "./shell-env.js"
export * from "./agent-sessions.js"
export * from "./stdio-transport.js"
export * from "./model-selection.js"
export * from "./session-skills.js"
export * from "./compaction.js"
export * from "./native-commands.js"
export * from "./question-events.js"
export * from "./turn-usage-events.js"
export * from "./usage-limits-events.js"
export * from "./usage-limits.js"
export * from "./steer-events.js"
export * from "./usage-limit-stops.js"
export * from "./harness-failure-stops.js"
export * from "./failure-text.js"
export { makeFlagSupport, TRUSTED_LAUNCH, trustArgs } from "./trusted-launch.js"
export { BOT_GOAL_REFUSAL, BOT_PLAN_MODE_REFUSAL, isPlanModeId } from "./bot-session-guard.js"
export * from "./agent-runtime-types.js"
export { harnessCatalog, OPENCODE_INSTALL_PATH } from "./harness-catalog.js"
export type { HarnessFingerprint } from "./harness-fingerprint.js"
export { linkProfileResource } from "./profile-resource.js"
export { installCommand, upgradeCommand } from "./harness-install.js"
export {
  executablePaths,
  harnessInvocation,
  locateExecutableOnPath,
  locateHarnessBinary
} from "./executable-locator.js"
export { binaryIdentity, makeVersionProber } from "./version-probe.js"
export type { VersionProbeOptions, VersionProber, VersionProberOptions } from "./version-probe.js"
export { clampFailureDetail, summarizeProcessFailure } from "./process-failure.js"
export { redactSecrets } from "./redact-secrets.js"

export const makeAgentRuntime = (config: AgentRuntimeConfig = {}): AgentRuntimeService => {
  const core = makeAgentRuntimeCore(config)
  const {
    createSessionEmitter,
    definitionFor,
    locateHarnessBinary,
    locateReadyBinaries,
    manageSession,
    providers,
    sessions,
    state,
    versions,
    withSessionLifecycle
  } = core

  const readinessOf = (definition: HarnessDefinition): Harness["readiness"] => {
    if (definition.disabledReason !== undefined) {
      return { detail: definition.disabledReason, state: "unavailable" }
    }
    const provider = providers.get(definition.provider)
    /* v8 ignore next 3 */
    if (provider === undefined) {
      return { detail: "Provider not available", state: "unavailable" }
    }
    return provider.readiness(definition)
  }

  return {
    catalog: harnessCatalog,
    discoverHarnesses: Effect.sync(() =>
      harnessCatalog.map((definition) => {
        let readiness = readinessOf(definition)
        if (readiness.state === "ready") {
          const path = locateHarnessBinary(definition)
          if (path !== undefined) {
            const version = versions.get(path)
            readiness = {
              ...readiness,
              path,
              ...(version === undefined ? {} : { version })
            }
          }
        }
        return {
          id: definition.id,
          name: definition.name,
          symbolName: definition.symbolName,
          source: "registry",
          launchKind:
            definition.launch?.kind === "npx" ? ("npx" as const) : ("executable" as const),
          enabled: true,
          readiness,
          ...(definition.installHint === undefined ? {} : { installHint: definition.installHint })
        }
      })
    ),
    listAgentSessions: (harnessId, account, options) =>
      adapterPromise("listAgentSessions", async () => {
        const definition = harnessCatalog.find((candidate) => candidate.id === harnessId)
        if (definition === undefined) {
          throw new Error(`Unknown harness: ${harnessId}`)
        }
        const provider = providers.get(definition.provider)
        /* v8 ignore next 3 */
        if (provider === undefined) {
          return []
        }
        const list = provider.listAgentSessions
        if (list === undefined) return []
        return newestAgentSessions(await list(definition, account, options), options?.limit)
      }),
    placeConfigValue: (harnessId, option, value) =>
      runtimeEffect("placeConfigValue", () => {
        const definition = harnessCatalog.find((candidate) => candidate.id === harnessId)
        const provider = definition === undefined ? undefined : providers.get(definition.provider)
        return placeConfigValue(option, value, provider?.reconcileConfigValue)
      }),
    readHarnessUsageLimits: (harnessId, cwd, account) =>
      Effect.gen(function* () {
        const definition = harnessCatalog.find((candidate) => candidate.id === harnessId)
        if (definition === undefined) {
          return unavailableUsageLimits(harnessId, `Unknown harness: ${harnessId}`)
        }

        const readiness = readinessOf(definition)
        if (readiness.state !== "ready") {
          return unavailableUsageLimits(harnessId, notReadyDetail(definition, readiness))
        }

        const read = providers.get(definition.provider)?.readUsageLimits
        if (read === undefined) return unavailableUsageLimits(harnessId, noUsageLimitsDetail)

        return yield* read(definition, cwd, account)
      }),
    refreshEnvironment: adapterPromise("refreshEnvironment", () => {
      const resolveEnv = config.resolveEnv
      if (resolveEnv === undefined) {
        return versions.probe(locateReadyBinaries(), state.currentEnv)
      }
      state.envRefresh ??= resolveEnv()
        .then((resolved) => {
          state.currentEnv = resolved
        })
        .then(() => versions.probe(locateReadyBinaries(), state.currentEnv))
        .finally(() => {
          state.envRefresh = undefined
        })
      return state.envRefresh
    }),
    refreshHarnessVersions: (harnessIds) =>
      adapterPromise("refreshHarnessVersions", async () => {
        await Promise.allSettled([state.envRefresh])
        const ids = new Set(harnessIds)
        const paths = harnessCatalog.flatMap((definition) => {
          if (!ids.has(definition.id)) return []
          const path = locateHarnessBinary(definition)
          return path === undefined ? [] : [path]
        })
        await versions.probe(paths, state.currentEnv, { force: true })
      }),
    createAgentSession: (harnessId, cwd, sink, account, toolGateway, sessionOptions) =>
      Effect.gen(function* () {
        const { definition, provider } = yield* definitionFor(harnessId)
        const guard = sessionGuardFor(sessionOptions)
        const events = createSessionEmitter()
        const created = yield* provider.createSession(
          definition,
          cwd,
          guard.emit(events.emit),
          account,
          toolGateway,
          sessionOptions
        )
        const { metadata, handle } = guard.adopt(created)
        manageSession(harnessId, metadata, cwd, handle, events.eventSource, sink, account)
        return metadata.sessionId
      }),
    inspectHarness: (harnessId, cwd, account, configSelections) =>
      definitionFor(harnessId).pipe(
        Effect.flatMap(({ definition, provider }) =>
          inspectHarnessSession({ harnessId, definition, provider, cwd, account, configSelections })
        )
      ),
    readHarnessFingerprint: (harnessId, cwd, account) =>
      Effect.flatMap(definitionFor(harnessId), ({ definition }) =>
        adapterPromise("readHarnessFingerprint", () =>
          readHarnessFingerprint(harnessId, locateHarnessBinary(definition), cwd, {
            ...withoutEnv(state.currentEnv, account?.unsetEnv),
            ...account?.env
          })
        )
      ),
    loadedAgentMetadata: (id) => sessions.get(id)?.metadata,
    loadedAgentSessionIds: () => [...sessions.keys()],
    loadedAgentSessions: () =>
      [...sessions].map(([sessionId, session]) => ({
        sessionId,
        harnessId: session.harnessId,
        resumable: session.handle.resumable !== false,
        ...(session.harnessAccountId === undefined
          ? {}
          : { harnessAccountId: session.harnessAccountId })
      })),
    loadAgentSession: (
      harnessId,
      agentSessionId,
      cwd,
      sink,
      account,
      toolGateway,
      sessionOptions
    ) =>
      adapterPromise("loadAgentSession", () =>
        withSessionLifecycle(agentSessionId, async () => {
          const existing = sessions.get(agentSessionId)
          if (
            existing !== undefined &&
            existing.handle.exited?.() !== true &&
            existing.harnessId === harnessId &&
            existing.cwd === cwd &&
            existing.harnessAccountId === account?.id
          ) {
            existing.sink = sink
            return existing.metadata
          }

          if (existing !== undefined) {
            await existing.chain
            if (sessions.get(agentSessionId) === existing) {
              sessions.delete(agentSessionId)
            }
            await Effect.runPromise(existing.handle.close).catch(() => undefined)
          }

          const { definition, provider } = await Effect.runPromise(definitionFor(harnessId))
          const guard = sessionGuardFor(sessionOptions)
          const events = createSessionEmitter()
          const loaded = await Effect.runPromise(
            provider.loadSession(
              definition,
              agentSessionId,
              cwd,
              guard.emit(events.emit),
              account,
              toolGateway,
              sessionOptions
            )
          )
          const adopted = guard.adopt({
            metadata: loaded.metadata ?? { configOptions: [], sessionId: loaded.sessionId },
            handle: loaded.handle
          })
          const { handle } = adopted
          const metadata = await keepChosenMode(
            adopted.metadata,
            handle,
            existing?.harnessId === harnessId ? existing.metadata : undefined
          )
          return manageSession(harnessId, metadata, cwd, handle, events.eventSource, sink, account)
        })
      ),
    ...makeAgentSessionOperations(core)
  }
}

const keepChosenMode = async (
  loaded: AgentSessionMetadata,
  handle: AgentSessionHandle,
  replaced: AgentSessionMetadata | undefined
): Promise<AgentSessionMetadata> => {
  const chosen = replaced?.modes?.currentModeId
  const modes = loaded.modes
  if (chosen === undefined || modes === undefined || modes.currentModeId === chosen) return loaded

  await Effect.runPromise(handle.setMode(chosen))
  return { ...loaded, modes: { ...modes, currentModeId: chosen } }
}

const noUsageLimitsDetail = "This harness does not expose account usage limits."

const notReadyDetail = (definition: HarnessDefinition, readiness: Harness["readiness"]): string =>
  `${definition.name} is unavailable: ${readiness.detail ?? "it isn't ready"}`
