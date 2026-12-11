import {
  executionJobNotFound,
  executionJobWaitMs,
  type ExecutionJob,
  type MachineCallOrigin,
  type MachineSummary
} from "@codevisor/api"
import {
  budgetedCodevisorWait,
  callCodevisorToolOnCloud,
  CodeExecutionToolError,
  codevisorToolRunsOnCloud,
  codevisorToolNames,
  codevisorToolScopes,
  shapedCodevisorAnswer,
  type CodeToolCall,
  type CodeToolInvoker
} from "@codevisor/automation/code-execution"
import { AppConnectionError } from "@codevisor/cloud-client"
import {
  gatewayToolError,
  type ExecutionJobs,
  type ExecutionRun,
  type FleetPeer
} from "@codevisor/mcp/gateway-core"

import type { GrantRuntime } from "./grants.js"

export const CODEVISOR_CLOUD = { id: "codevisor-cloud", name: "Codevisor Cloud" } as const

const CODEVISOR_PREFIX = "codevisor."
const scopes = codevisorToolScopes(codevisorToolNames())

export interface HostedCallDeps {
  readonly runtime: GrantRuntime
  readonly jobs: ExecutionJobs
  readonly execution: ExecutionRun
  readonly now: () => number
}

export const makeHostedInvoker = (deps: HostedCallDeps): CodeToolInvoker => ({
  invoke: async (call) => {
    try {
      await deps.runtime.ready()
      return await route(deps, call)
    } catch (cause) {
      if (deps.runtime.revoked()) {
        throw new CodeExecutionToolError(
          `${deps.runtime.grant.clientName}'s access to Codevisor was revoked, so this call stopped; anything it already sent to a machine may or may not have completed`
        )
      }
      if (cause instanceof AppConnectionError) {
        throw new CodeExecutionToolError(
          `Codevisor Cloud can't reach your machines: ${cause.message}`
        )
      }
      throw gatewayToolError(cause)
    }
  }
})

const route = async (deps: HostedCallDeps, { path, args, target }: CodeToolCall) => {
  if (target?.machine !== undefined) return onMachine(deps, target.machine, path, args)
  if (path === "search") return emptySearch
  if (!path.startsWith(CODEVISOR_PREFIX)) throw notOnCloud(deps, path)

  const tool = path.slice(CODEVISOR_PREFIX.length)
  const local = localAnswer(deps, tool, args)
  if (local !== undefined) return local
  switch (scopes[tool]) {
    case "account":
      return onAccount(deps, tool, args)
    case "chat":
      throw new CodeExecutionToolError(
        `${tool} belongs to a Codevisor chat, and ${deps.runtime.grant.clientName} reaches Codevisor without one`
      )
    case "machine":
      if (startsOnSandbox(tool, args)) return onAccount(deps, tool, args)
      throw new CodeExecutionToolError(
        `${tool} runs on one of your machines; pass machine (an id or name). ${machineList(deps)}`
      )
    /* v8 ignore next 2 */
    default:
      throw new CodeExecutionToolError(`Unknown Codevisor tool: ${tool}`)
  }
}

const emptySearch = {
  items: [],
  total: 0,
  note: 'Codevisor Cloud runs no tools itself. Search a machine with (await machines.get("<name>")).tools.search({ query }), or every online machine with machines.current.tools.search({ query, machines: "all" }).'
}

export const grantOrigin = (runtime: GrantRuntime): MachineCallOrigin => ({
  machineId: runtime.grant.deviceId,
  machineName: runtime.grant.clientName
})

const origin = (deps: HostedCallDeps): MachineCallOrigin => grantOrigin(deps.runtime)

export const accountMachine = (runtime: GrantRuntime): FleetPeer | undefined =>
  reachablePeers(runtime.fleet.peers())[0]

const onMachine = (deps: HostedCallDeps, machine: string, path: string, args: unknown) => {
  const { fleet } = deps.runtime
  const peer = fleet.byId(machine) ?? fleet.byName(machine)
  if (peer === undefined) {
    throw new CodeExecutionToolError(`No machine matches "${machine}". ${machineList(deps)}`)
  }
  return fleet.invoke(peer, path, args, origin(deps), deps.execution.signal)
}

const onAccount = (deps: HostedCallDeps, tool: string, args: unknown) => {
  const path = `${CODEVISOR_PREFIX}${tool}`
  const peer = accountMachine(deps.runtime)
  if (peer !== undefined) {
    return deps.runtime.fleet.invoke(peer, path, args, origin(deps), deps.execution.signal)
  }
  if (codevisorToolRunsOnCloud(tool)) {
    const cloud = deps.runtime.cloud()
    return callCodevisorToolOnCloud(tool, args, {
      cloudUrl: cloud.url,
      token: cloud.token,
      clientId: deps.runtime.grant.deviceId,
      signal: deps.execution.signal,
      deadline: deps.execution.deadline()
    })
  }
  throw new CodeExecutionToolError(
    `${tool} needs one of your machines online with a Codevisor version that takes calls from apps. ${machineList(deps)}`
  )
}

const startsOnSandbox = (tool: string, args: unknown): boolean =>
  tool === "agents.start" && isRecord(args) && args["sandbox"] !== undefined

const reachablePeers = (peers: ReadonlyArray<FleetPeer>): ReadonlyArray<FleetPeer> =>
  peers
    .filter(
      (peer) =>
        peer.presence.online &&
        peer.presence.connectedAgents === true &&
        peer.presence.ephemeral === undefined
    )
    .toSorted((left, right) => left.id.localeCompare(right.id))

const notOnCloud = (deps: HostedCallDeps, path: string): CodeExecutionToolError =>
  new CodeExecutionToolError(
    `${path} isn't on Codevisor Cloud, which runs no tools itself. Call it on a machine: (await machines.get("<name>")).tools["${path}"](args). ${machineList(deps)}`
  )

const machineList = (deps: HostedCallDeps): string => {
  const peers = deps.runtime.fleet.peers()
  if (peers.length === 0) return "No machines are connected to this account."
  const listed = peers.map(
    (peer) => `${peer.name} (${peer.id}, ${peer.presence.online ? "online" : "offline"})`
  )
  return `Machines: ${listed.join(", ")}.`
}

const localAnswer = (
  deps: HostedCallDeps,
  tool: string,
  args: unknown
): Promise<unknown> | undefined => {
  switch (tool) {
    case "machines.list":
      return Promise.resolve(machinesList(deps))
    case "context.current":
      return Promise.resolve({
        externalClient: { name: deps.runtime.grant.clientName },
        machine: { machineId: CODEVISOR_CLOUD.id, name: CODEVISOR_CLOUD.name }
      })
    case "jobs.list":
      return Promise.resolve(
        shapedCodevisorAnswer(tool, { jobs: ownJobs(deps).map(withoutOutputPath) })
      )
    case "jobs.get":
      return Promise.resolve(getJob(deps, args))
    case "jobs.wait":
      return waitForJob(deps, args)
    case "jobs.cancel":
      return cancelJob(deps, args)
    default:
      return undefined
  }
}

const machinesList = (deps: HostedCallDeps) => {
  const cloud: MachineSummary = {
    id: CODEVISOR_CLOUD.id,
    name: CODEVISOR_CLOUD.name,
    online: true,
    lastSeen: new Date(deps.now()).toISOString(),
    isCurrent: true
  }
  return shapedCodevisorAnswer("machines.list", {
    machines: [cloud, ...deps.runtime.fleet.summaries()]
  })
}

const ownJobs = (deps: HostedCallDeps): ReadonlyArray<ExecutionJob> =>
  deps.jobs.list(deps.runtime.grant.id)

const ownedJobId = (deps: HostedCallDeps, args: unknown): string => {
  const jobId = isRecord(args) && typeof args["jobId"] === "string" ? args["jobId"] : ""
  if (jobId === "") throw new CodeExecutionToolError("Pass jobId")
  if (!ownJobs(deps).some((job) => job.jobId === jobId)) {
    throw new CodeExecutionToolError(executionJobNotFound(jobId), { code: "not_found" })
  }
  return jobId
}

const getJob = (deps: HostedCallDeps, args: unknown): unknown => {
  const jobId = ownedJobId(deps, args)
  const job = deps.jobs.get(jobId)
  if (job === undefined) throw new CodeExecutionToolError(executionJobNotFound(jobId))
  return shapedCodevisorAnswer("jobs.get", withoutOutputPath(job))
}

const waitForJob = async (deps: HostedCallDeps, args: unknown): Promise<unknown> => {
  const jobId = ownedJobId(deps, args)
  const budgeted = budgetedCodevisorWait("jobs.wait", args, deps.execution.deadline())
  const requested = isRecord(budgeted.payload) ? budgeted.payload["timeoutMs"] : undefined
  const waited = await deps.jobs.wait(
    jobId,
    executionJobWaitMs(typeof requested === "number" ? requested : undefined),
    deps.execution.signal
  )
  if (waited === undefined) throw new CodeExecutionToolError(executionJobNotFound(jobId))
  const answer = shapedCodevisorAnswer("jobs.wait", {
    job: withoutOutputPath(waited.job),
    timedOut: waited.timedOut
  })
  if (budgeted.clampedToMs === undefined || !isRecord(answer)) return answer
  return { ...answer, clampedToMs: budgeted.clampedToMs }
}

const cancelJob = async (deps: HostedCallDeps, args: unknown): Promise<unknown> => {
  const jobId = ownedJobId(deps, args)
  const job = await deps.jobs.cancel(jobId)
  if (job === undefined) throw new CodeExecutionToolError(executionJobNotFound(jobId))
  return shapedCodevisorAnswer("jobs.cancel", withoutOutputPath(job))
}

const withoutOutputPath = ({ outputPath: _outputPath, ...job }: ExecutionJob) => job

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
