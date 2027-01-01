import { tmpdir } from "node:os"

import type { AgentSessionMetadata } from "@codevisor/agent-runtime"
import type { Harness, HarnessCapability } from "@codevisor/api"

import { decorateHarnessSettings } from "../infra/harness-preferences.js"
import type { CodevisorServerServices, EventFanout } from "../server-context.js"
import { existingDirectoryIn, run } from "../server-http.js"
import {
  InspectionFailure,
  makeCapabilityMemory,
  type CapabilityFreshness,
  type CapabilityMemory
} from "./harness-capability-memory.js"
import { conflictFrom } from "./harness-errors.js"

interface CapabilityQuery {
  readonly cwd: string
  readonly requestedHarnessId: string | undefined
  readonly requestedConfigSelections: Readonly<Record<string, string>>
  readonly freshness: CapabilityFreshness
}

export const discoverCapabilities = async (
  services: CodevisorServerServices,
  url: URL
): Promise<{ readonly harnesses: ReadonlyArray<HarnessCapability> }> => {
  const cwd =
    (await existingDirectoryIn(services.checkouts, url.searchParams.get("cwd"))) ?? tmpdir()
  const requestedHarnessId = url.searchParams.get("harnessId")?.trim() || undefined
  const query = {
    cwd,
    requestedHarnessId,
    requestedConfigSelections: capabilityConfigSelections(url),
    freshness: capabilityFreshness(url)
  }
  const harnesses = await discoverHarnesses(services, false, requestedHarnessId)
  const readyHarnesses = harnesses.filter(
    (harness) => harness.enabled && harness.readiness.state === "ready"
  )
  const pendingCapabilities = pendingSignInCapabilities(harnesses)
  return {
    harnesses: await Promise.all(
      readyHarnesses.map((harness) => inspectHarnessCapability(services, harness, query))
    ).then((inspected) => [...inspected, ...pendingCapabilities])
  }
}

const capabilityFreshness = (url: URL): CapabilityFreshness => {
  const check = url.searchParams.get("check")
  return check === "known" || check === "now" ? check : "recent"
}

const capabilityConfigSelections = (url: URL): Record<string, string> => {
  return Object.fromEntries(
    [...url.searchParams.entries()].flatMap(([key, value]) =>
      key.startsWith("config.") && key.length > "config.".length
        ? [[key.slice("config.".length), value] as const]
        : []
    )
  )
}

const pendingSignInCapabilities = (
  harnesses: ReadonlyArray<Harness>
): ReadonlyArray<HarnessCapability> => {
  const signInPending = harnesses.filter(
    (harness) =>
      !harness.enabled && harness.desiredEnabled === true && harness.readiness.state === "ready"
  )
  return signInPending.map((harness) => ({
    harness,
    configOptions: []
  }))
}

const capabilityFromMetadata = (
  harness: Harness,
  metadata: AgentSessionMetadata
): HarnessCapability => {
  return {
    harness,
    ...(metadata.modes === undefined ? {} : { modes: metadata.modes }),
    configOptions: metadata.configOptions,
    ...(metadata.supportsGoals === undefined ? {} : { supportsGoals: metadata.supportsGoals }),
    ...(metadata.supportsSteering === undefined
      ? {}
      : { supportsSteering: metadata.supportsSteering }),
    ...(metadata.steersAtNextStep === true ? { steersAtNextStep: true } : {}),
    ...(metadata.skills === undefined ? {} : { skills: metadata.skills }),
    ...(metadata.unappliedConfigSelections === undefined
      ? {}
      : { unappliedConfigSelections: metadata.unappliedConfigSelections })
  }
}

const capabilityMemories = new WeakMap<CodevisorServerServices, CapabilityMemory>()

const capabilityMemory = (services: CodevisorServerServices): CapabilityMemory => {
  let memory = capabilityMemories.get(services)
  if (memory === undefined) {
    memory = makeCapabilityMemory()
    capabilityMemories.set(services, memory)
  }
  return memory
}

export const forgetCapabilitiesAfterSignIn = (
  services: CodevisorServerServices,
  fanout: EventFanout
): (() => void) =>
  fanout.subscribe(({ kind, subjectId }) => {
    if (kind === "harness.auth.updated") capabilityMemory(services).forget(subjectId)
  })

const inspectHarnessCapability = async (
  services: CodevisorServerServices,
  harness: Harness,
  { cwd, requestedHarnessId, requestedConfigSelections, freshness }: CapabilityQuery
): Promise<HarnessCapability> => {
  const configSelections = requestedHarnessId === harness.id ? requestedConfigSelections : undefined
  try {
    const account = await services.auth?.activeAccountContext(harness.id)
    const fingerprint = () =>
      run(services.agents.readHarnessFingerprint(harness.id, cwd, account)).catch(() => ({
        program: "",
        project: cwd
      }))
    const { program, project } = await fingerprint()
    const capability = await capabilityMemory(services).check({
      request: { harnessId: harness.id, accountId: account?.id, project, configSelections },
      program,
      freshness,
      fingerprint,
      inspect: async () => {
        const metadata = await run(
          services.agents.inspectHarness(harness.id, cwd, account, configSelections)
        )
        return capabilityFromMetadata(harness, metadata)
      }
    })
    return { ...capability, harness }
  } catch (cause) {
    return failedHarnessCapability(harness, cause)
  }
}

const failedHarnessCapability = (harness: Harness, cause: unknown): HarnessCapability => {
  if (!(cause instanceof InspectionFailure)) {
    logFailure(harness, "it will be missing from the model picker", cause)
    return { harness, configOptions: [], inspectionFailed: true }
  }
  if (cause.lastKnown === undefined) {
    logFailure(harness, "it will be missing from the model picker", cause.cause)
    return { harness, configOptions: [], inspectionFailed: true }
  }
  logFailure(harness, "showing its last known models", cause.cause)
  return { ...cause.lastKnown, harness, inspectionFailed: true }
}

const logFailure = (harness: Harness, outcome: string, cause: unknown): void => {
  console.error(
    `[harnesses] inspecting ${harness.id} failed; ${outcome}: ${conflictFrom(cause).message}`
  )
}

const discoverHarnessesWithAuthMode = async (
  services: CodevisorServerServices,
  authMode: "passive" | "force" | "settle" | "stored",
  harnessId?: string,
  includeLifecycle = false
): Promise<ReadonlyArray<Harness>> => {
  const discovered = await decorateHarnessSettings(
    services.db,
    await run(services.db.applyHarnessSettings(await run(services.agents.discoverHarnesses)))
  )
  const filtered =
    harnessId === undefined ? discovered : discovered.filter((harness) => harness.id === harnessId)
  let harnesses = filtered
  if (includeLifecycle && services.lifecycle !== undefined) {
    harnesses = await services.lifecycle.decorateHarnesses(filtered)
  }
  if (services.auth === undefined) return harnesses
  if (authMode === "stored") return services.auth.decorateHarnessesFromStoredState(harnesses)
  return services.auth.decorateHarnesses(harnesses, authMode)
}

export const discoverHarnesses = (
  services: CodevisorServerServices,
  forceAuth = false,
  harnessId?: string,
  includeLifecycle = false
): Promise<ReadonlyArray<Harness>> =>
  discoverHarnessesWithAuthMode(
    services,
    forceAuth ? "force" : "passive",
    harnessId,
    includeLifecycle
  )

export const discoverHarnessesFromStoredAuthState = (
  services: CodevisorServerServices
): Promise<ReadonlyArray<Harness>> =>
  discoverHarnessesWithAuthMode(services, "stored", undefined, true)

export const discoverSettledHarnesses = (
  services: CodevisorServerServices
): Promise<ReadonlyArray<Harness>> =>
  discoverHarnessesWithAuthMode(services, "settle", undefined, true)
