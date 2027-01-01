import type { SandboxProvider } from "@codevisor/sandboxes/core"

import type { ManagerDeps, RecordWriter } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"
import { field, type SandboxReach } from "./sandbox-reach.js"
import { extendActiveLease } from "./tend.js"

const startPath = "/v1/projects/from-git?background=1"
const pollIntervalMs = 2000
const maxReadFailures = 3

export const cloneProject = async (
  deps: ManagerDeps,
  record: RecordWriter,
  provider: SandboxProvider,
  reach: SandboxReach,
  signal?: AbortSignal
): Promise<string> => {
  const sandbox = record.current()
  let id = sandbox.cloneId
  if (!id) {
    const response = await startClone(deps, record, provider, reach, signal)
    const cloneId = field(response, "cloneId")
    if (typeof cloneId !== "string") return projectId(response)
    id = cloneId
    await record.update({ cloneId })
  }

  const path = "/v1/projects/from-git/" + encodeURIComponent(id)
  const { clock } = deps.services.runtime
  let failures = 0
  for (;;) {
    const current = await keepWorking(deps, record, provider, signal)
    let status: unknown
    try {
      status = await reach.request("GET", path)
      failures = 0
    } catch (cause) {
      failures += 1
      if (failures >= maxReadFailures) throw cause
      await clock.sleep(pollIntervalMs)
      continue
    }
    if (field(status, "cloneId") === undefined) return projectId(status)
    const line = describeProgress(field(status, "progress"))
    if (line && line !== current.cloneProgress) {
      await record.update({ cloneProgress: line })
      await deps.log(sandbox.id, [line])
    }
    await clock.sleep(pollIntervalMs)
  }
}

const startClone = async (
  deps: ManagerDeps,
  record: RecordWriter,
  provider: SandboxProvider,
  reach: SandboxReach,
  signal?: AbortSignal
): Promise<unknown> => {
  const sandbox = record.current()
  const body = {
    url: sandbox.repoUrl,
    name: sandbox.projectName ?? sandbox.name,
    startsOnNewBranch: true
  }
  if (reach.slowly === undefined) return reach.request("POST", startPath, body)

  const { clock } = deps.services.runtime
  const name = `clone-${sandbox.provisionId ?? sandbox.id}`
  let answer = await reach.slowly.begin(name, "POST", startPath, body)
  let failures = 0
  while (answer.state === "running") {
    await clock.sleep(pollIntervalMs)
    await keepWorking(deps, record, provider, signal)
    try {
      answer = await reach.slowly.look(name)
      failures = 0
    } catch (cause) {
      failures += 1
      if (failures >= maxReadFailures) throw cause
    }
  }
  return answer.reply
}

const keepWorking = async (
  deps: ManagerDeps,
  record: RecordWriter,
  provider: SandboxProvider,
  signal?: AbortSignal
): Promise<StoredSandbox> => {
  signal?.throwIfAborted()
  const sandbox = record.current()
  const current = await deps.records.existing(sandbox.id)
  if (current.cancelled || current.setupOwner !== sandbox.setupOwner)
    throw new Error("Sandbox setup was cancelled or moved to another worker")

  if (current.expiresAt) {
    const expiresAt = await extendActiveLease(provider, current, deps.services.runtime.clock.now())
    if (expiresAt) await record.update({ expiresAt })
  }
  signal?.throwIfAborted()
  return current
}

const projectId = (response: unknown): string => {
  const id = field(response, "id")
  if (typeof id !== "string") throw new Error("The sandbox didn't return a project id")
  return id
}

const stages = new Map([
  ["connecting", "Connecting to Git"],
  ["counting", "Counting objects"],
  ["receiving", "Receiving objects"],
  ["resolving", "Resolving deltas"],
  ["checkout", "Checking out files"],
  ["copying", "Copying files"]
])

const describeProgress = (progress: unknown) => {
  const stage = stages.get(String(field(progress, "stage")))
  if (!stage) return undefined
  const percent = field(progress, "percent")
  return typeof percent === "number" ? `${stage} ${percent}%` : stage
}
