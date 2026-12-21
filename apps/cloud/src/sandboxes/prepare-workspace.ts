import type { SandboxProvider } from "@codevisor/sandboxes/core"

import { cloneProject } from "./clone.js"
import { pushEnvironment, pushGitSignIns, selectsHarness } from "./environment-push.js"
import { isoNow, type ManagerDeps, type RecordWriter } from "./manager-deps.js"
import type { SandboxReach } from "./sandbox-reach.js"
import type { Stepper } from "./setup-steps.js"
import { placeWorkspace } from "./workspace.js"

interface Setup {
  readonly deps: ManagerDeps
  readonly record: RecordWriter
  readonly provider: SandboxProvider
  readonly reach: SandboxReach
  readonly steps: Stepper
  readonly say: (line: string) => Promise<void>
}

export const prepareWorkspace = async (setup: Setup): Promise<void> => {
  const { deps, record, reach } = setup
  const cloned = await prepareProject(setup)
  if (record.current().remoteProjectId) return

  const { cloneId: _clone, cloneProgress: _progress, ...prepared } = record.current()
  await record.replace({ ...prepared, setupAction: "placing" })
  const placed = await placeWorkspace(
    reach,
    record.current(),
    cloned,
    deps.services.runtime.newId,
    () => isoNow(deps)
  )
  const { setupAction: _placing, ...current } = record.current()
  await record.replace({ ...current, ...placed })
}

const prepareProject = async (setup: Setup): Promise<string | undefined> => {
  const { record, steps, deps, reach } = setup
  const sandbox = record.current()
  const synced = sandbox.steps?.some((step) => step.stage === "sync" && step.endedAt)
  if (synced) return clone(setup)

  await steps.begin("sync")
  let gitSignIns = 0
  if (sandbox.platform === "linux") {
    gitSignIns = await timed(setup, "Git sign-ins", () => pushGitSignIns(reach, deps.environment))
    if (sandbox.repoUrl && !sandbox.remoteProjectId) return cloneDuringSync(setup, gitSignIns)
  }
  await sync(setup, gitSignIns)
  return clone(setup)
}

const cloneDuringSync = async (setup: Setup, gitSignIns: number) => {
  const controller = new AbortController()
  const [project, environment] = await Promise.allSettled([
    clone(setup, controller.signal),
    sync(setup, gitSignIns).catch((cause: unknown) => {
      controller.abort(cause)
      throw cause
    })
  ])
  if (environment.status === "rejected") throw environment.reason
  if (project.status === "rejected") throw project.reason
  return project.value
}

const sync = async (setup: Setup, gitSignIns: number): Promise<void> => {
  const { record, deps, reach, steps, say } = setup
  const sandbox = record.current()
  let selected: string | undefined
  if (selectsHarness(sandbox)) {
    selected = sandbox.agent?.harness ?? (await deps.records.existing(sandbox.id)).harnessId
  }
  const pushed = await timed(setup, "Environment sync", () =>
    pushEnvironment(reach, deps.environment, sandbox.platform, selected)
  )
  await say(
    `Copied ${pushed.entries} settings and sign-ins, ${pushed.skillBlobs} skills and ${pushed.gitSignIns + gitSignIns} git sign-ins`
  )
  for (const failed of pushed.failedSteps) await say(`Applying on the sandbox failed: ${failed}`)
  await steps.end("sync")
}

const clone = async (setup: Setup, signal?: AbortSignal): Promise<string | undefined> => {
  const { deps, record, provider, reach, steps } = setup
  const sandbox = record.current()
  if (sandbox.remoteProjectId) return undefined
  await record.update({ state: "cloning" })
  await steps.begin("clone")
  if (!sandbox.repoUrl) return undefined

  await record.update({ setupAction: "placing" })
  signal?.throwIfAborted()
  const project = await timed(setup, "Git clone", () =>
    cloneProject(deps, record, provider, reach, signal)
  )
  if (sandbox.platform === "linux") await steps.end("clone")
  return project
}

const timed = async <T>(setup: Setup, label: string, work: () => Promise<T>): Promise<T> => {
  const { clock } = setup.deps.services.runtime
  const start = clock.now()
  const result = await work()
  await setup.say(`${label} took ${clock.now() - start} ms`)
  return result
}
