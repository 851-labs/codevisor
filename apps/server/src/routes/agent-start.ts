import { randomUUID } from "node:crypto"

import { withRunningThoughtLevel } from "@codevisor/agent-runtime"
import {
  chosenMode,
  DEFAULT_SUBSCRIPTION_EVENTS,
  modeChoices,
  StartAgentRequest,
  type AgentRef,
  type SessionSummary,
  type StartedAgent,
  withoutModeChoices
} from "@codevisor/api"

import { startStep as measureStart } from "../infra/agent-start-timing.js"
import { HttpFailure, readSchema, run, writeJson } from "../server-context.js"
import { agentProjectId } from "./agent-start-project.js"
import { startOnce, type StartResult } from "./agent-start-result.js"
import {
  profileIsInCloud,
  startAgentOnCloudSandbox,
  startAgentOnSandbox
} from "./agent-start-sandbox.js"
import { delegateFromSandboxBot } from "./bot-sandbox-agents.js"
import { assertAgentVerified, remoteCallerAgent } from "./fleet-calls.js"
import { allocateProjectWorktree } from "./project-worktree-create.js"
import {
  defaultPromptDelivery,
  deliverQueuedPrompt,
  refuseWhileUpdating
} from "./prompt-delivery.js"
import { drainPromptQueue } from "./prompt-queue.js"
import type { RouteContext } from "./route-context.js"
import { createSessionIfMissing, findSession } from "./session-workspace.js"
import { deleteServerSession } from "./sessions.js"

const startStep = <T>({ config }: RouteContext, step: string, work: () => Promise<T>) =>
  measureStart(() => config.cloud?.machineName?.() ?? config.name, step, work)

export const AGENT_START_CLEANUP_MS = 30_000

export const startAgent = async (route: RouteContext): Promise<boolean> => {
  const request = await startStep(route, "read request", () =>
    readSchema(route.request, StartAgentRequest)
  )
  const caller = await startStep(route, "resolve caller", () => callerOf(route, request))
  const start = () => startForCaller(route, request, caller)
  const action = request.clientActionId
  let result: StartResult
  if (action === undefined) result = await start()
  else {
    const key = {
      machine: caller.creator?.machineId ?? route.config.id,
      caller: caller.creator?.agentId ?? "",
      action
    }
    result = await startOnce(route.services.db, key, start, (step, work) =>
      startStep(route, step, work)
    )
  }
  writeJson(route.response, result.status, result.body)
  return true
}

const startForCaller = async (
  route: RouteContext,
  request: StartAgentRequest,
  caller: AgentCaller
): Promise<StartResult> => {
  const harnessId = harnessFor(request, caller)
  assertLimitArrives(request, caller)
  const sandboxPlan = {
    harnessId,
    callerSessionId: caller.sessionId,
    callerModel: inheritedModel(caller, harnessId),
    callerProjectId: caller.projectId
  }
  const delegated = await startStep(route, "delegate sandbox bot", () =>
    delegateFromSandboxBot(route, request, sandboxPlan)
  )
  if (delegated !== undefined) return delegated
  assertPlacementChosen(request)
  const { sandbox } = request
  if (
    sandbox !== undefined &&
    (await startStep(route, "resolve profile", () => profileIsInCloud(route, sandbox)))
  ) {
    return startStep(route, "cloud sandbox", () =>
      startAgentOnCloudSandbox(route, request, sandboxPlan)
    )
  }
  const created: Array<() => Promise<unknown>> = []
  const projectId = await startStep(route, "resolve project", () =>
    agentProjectId(route, request, caller.projectId, created)
  )
  if (sandbox !== undefined) {
    const plan = {
      projectId,
      harnessId,
      callerSessionId: caller.sessionId,
      callerModel: inheritedModel(caller, harnessId)
    }
    try {
      return await startStep(route, "local sandbox", () =>
        startAgentOnSandbox(route, { ...request, sandbox }, plan)
      )
    } catch (cause) {
      throw await startStep(route, "rollback", () => rolledBack(cause, created))
    }
  }

  try {
    const started = await startPlanned(route, request, { projectId, harnessId, caller }, created)
    return { status: 201, body: started }
  } catch (cause) {
    throw await startStep(route, "rollback", () => rolledBack(cause, created))
  }
}

const assertLimitArrives = (request: StartAgentRequest, caller: AgentCaller): void => {
  if (request.sandbox === undefined || caller.sessionId !== undefined) return
  if (chosenMode(caller.configSelections) === undefined) return
  throw new HttpFailure(
    422,
    "Your permission mode can't be passed on to a sandbox of another machine. Leave out machine to start the agent in a sandbox of your own"
  )
}

const assertPlacementChosen = (request: StartAgentRequest): void => {
  if (request.sandbox !== undefined && !fitsSandbox(request.checkout)) {
    throw new HttpFailure(
      422,
      'With sandbox, leave out checkout to work in a fresh clone of the project there, or pass checkout: "none" for an empty folder with no project'
    )
  }
  if (request.sandbox === undefined && request.checkout === undefined) {
    throw new HttpFailure(422, 'Pass checkout: "worktree", "shared", "project", or "none"')
  }
  if (request.standalone === true && request.checkout === "shared") {
    throw new HttpFailure(
      422,
      'A standalone agent needs its own workspace: pass checkout: "worktree", "project", or "none"'
    )
  }
}

const fitsSandbox = (checkout: StartAgentRequest["checkout"]): boolean =>
  checkout === undefined || checkout === "none"

interface AgentCaller {
  readonly sessionId: string | undefined
  readonly creator: AgentRef | undefined
  readonly projectId: string | undefined
  readonly workspaceId: string | undefined
  readonly isOwned: boolean
  readonly worktreeName: string | undefined
  readonly harnessId: string | undefined
  readonly configSelections: Readonly<Record<string, string>> | undefined
}

interface AgentPlan {
  readonly projectId: string
  readonly harnessId: string
  readonly caller: AgentCaller
}

interface Placement {
  readonly workspaceId?: string
  readonly worktreeName?: string
}

const startPlanned = async (
  route: RouteContext,
  request: StartAgentRequest,
  plan: AgentPlan,
  created: Array<() => Promise<unknown>>
): Promise<StartedAgent> => {
  const { services, fanout, routeState, config } = route
  const placement = await startStep(route, "prepare checkout", () =>
    placementFor(route, request, plan, created)
  )
  const { session } = await startStep(route, "create session", () =>
    createSessionIfMissing(
      services,
      fanout,
      routeState,
      config,
      {
        projectId: plan.projectId,
        harnessId: plan.harnessId,
        title: request.title,
        createdBy: "agent",
        ...placement,
        ...optionalFields(request, plan)
      },
      true,
      plan.caller.creator
    )
  )
  created.push(() => deleteServerSession(services, fanout, session.id))
  if (request.standalone === true)
    await startStep(route, "detach session", () => run(services.db.detachSession(session.id)))

  const subscribed = await startStep(route, "subscribe caller", () =>
    subscribeCaller(route, plan.caller, session.id)
  )
  const delivered = await sendFirstPrompt(route, session.id, request.prompt, plan.caller.creator)
  return { ...startedAgent(session, placement), delivered, subscribed }
}

const callerOf = async (route: RouteContext, request: StartAgentRequest): Promise<AgentCaller> => {
  if (request.callerAgentId === undefined) return remoteCaller(request, undefined)
  if (isRemoteCaller(request, route.config.id)) {
    return remoteCaller(request, verifiedRemoteCaller(route, request))
  }
  const session = await findSession(route.services.db, request.callerAgentId)
  if (session === undefined) throw new HttpFailure(422, `Unknown caller: ${request.callerAgentId}`)
  const runtime = await run(route.services.db.getSessionRuntimeState(session.id))
  return localCaller(session, runtime, route.config.id)
}

const isRemoteCaller = (request: StartAgentRequest, serverId: string): boolean =>
  request.callerAgentMachineId !== undefined && request.callerAgentMachineId !== serverId

const verifiedRemoteCaller = (route: RouteContext, request: StartAgentRequest): AgentRef => {
  const claimed = { agentId: request.callerAgentId!, machineId: request.callerAgentMachineId! }
  const verified = remoteCallerAgent(route.services, route.request)
  assertAgentVerified(route.config.id, claimed, verified)
  return claimed
}

const remoteCaller = (
  { callerDefaults }: StartAgentRequest,
  creator: AgentRef | undefined
): AgentCaller => ({
  sessionId: undefined,
  creator,
  projectId: undefined,
  workspaceId: undefined,
  isOwned: false,
  worktreeName: undefined,
  harnessId: callerDefaults?.harness,
  configSelections: callerDefaults?.configSelections
})

const localCaller = (
  session: SessionSummary,
  runtime: unknown,
  machineId: string
): AgentCaller => ({
  sessionId: session.id,
  creator: { agentId: session.id, machineId },
  projectId: session.projectId,
  workspaceId: session.workspaceId,
  isOwned: session.createdByAgentId !== undefined && session.isDetached !== true,
  worktreeName: session.worktreeName,
  harnessId: session.harnessId,
  configSelections: withRunningThoughtLevel(
    withoutModeChoices(session.configSelections ?? {}),
    runtime
  )
})

const harnessFor = (request: StartAgentRequest, caller: AgentCaller): string => {
  const harnessId = request.harness ?? caller.harnessId
  if (harnessId === undefined) {
    throw new HttpFailure(422, "Pass harness: a harness id from harnesses.list")
  }
  return harnessId
}

const placementFor = async (
  route: RouteContext,
  request: StartAgentRequest,
  plan: AgentPlan,
  created: Array<() => Promise<unknown>>
): Promise<Placement> => {
  if (request.checkout === "shared") return sharedPlacement(plan)
  const shown = belongsToItsStarter(request, plan) ? {} : { workspaceId: randomUUID() }
  if (startsInProjectFolder(request)) return shown
  const { services, config, fanout } = route
  const allocated = await allocateProjectWorktree(
    { services, config, fanout, serverId: config.id },
    plan.projectId,
    {}
  )
  created.push(allocated.rollBack)
  return { ...shown, worktreeName: allocated.worktree.name }
}

const belongsToItsStarter = (request: StartAgentRequest, { caller }: AgentPlan): boolean => {
  if (request.standalone === true || caller.creator === undefined) return false
  return caller.sessionId === undefined || caller.workspaceId !== undefined || caller.isOwned
}

const startsInProjectFolder = (request: StartAgentRequest): boolean =>
  request.checkout === "none" || request.checkout === "project"

const sharedPlacement = ({ caller, projectId }: AgentPlan): Placement => {
  if (caller.workspaceId === undefined || caller.projectId !== projectId) {
    throw new HttpFailure(
      422,
      'checkout: "shared" joins your own workspace, so it runs on your own machine, in your project'
    )
  }
  return {
    workspaceId: caller.workspaceId,
    ...(caller.worktreeName === undefined ? {} : { worktreeName: caller.worktreeName })
  }
}

const optionalFields = (request: StartAgentRequest, plan: AgentPlan) => {
  const configSelections = configSelectionsFor(request.model, plan.harnessId, plan.caller)
  return {
    ...createdByFields(plan.caller.creator),
    ...(request.labels === undefined ? {} : { labels: request.labels }),
    ...(configSelections === undefined ? {} : { configSelections })
  }
}

const createdByFields = (creator: AgentRef | undefined) => {
  if (creator === undefined) return {}
  return { createdByAgentId: creator.agentId, createdByAgentMachineId: creator.machineId }
}

const configSelectionsFor = (
  model: string | undefined,
  harnessId: string,
  caller: AgentCaller
): Readonly<Record<string, string>> | undefined => {
  const inherited =
    caller.harnessId === harnessId ? caller.configSelections : modeChoices(caller.configSelections)
  if (model !== undefined) return { ...inherited, model }
  if (caller.sessionId === undefined) return inherited
  return undefined
}

const inheritedModel = (caller: AgentCaller, harnessId: string): string | undefined =>
  caller.harnessId === harnessId ? caller.configSelections?.["model"] : undefined

const subscribeCaller = async (
  { services }: RouteContext,
  caller: AgentCaller,
  agentId: string
): Promise<boolean> => {
  if (caller.sessionId === undefined) return caller.creator !== undefined
  await run(
    services.db.createSessionSubscription({
      subscriberSessionId: caller.sessionId,
      targetSessionId: agentId,
      events: DEFAULT_SUBSCRIPTION_EVENTS,
      once: false
    })
  )
  return true
}

const sendFirstPrompt = async (
  route: RouteContext,
  agentId: string,
  prompt: string,
  sentByAgent: AgentRef | undefined
) => {
  const { services, fanout, routeState, config } = route
  await startStep(route, "check update", () => refuseWhileUpdating(services, routeState, agentId))
  const queued = await startStep(route, "queue prompt", () =>
    run(
      services.db.createPromptQueueItem(agentId, prompt, [], undefined, undefined, "user", {
        sentByAgent
      })
    )
  )
  const outcome = await startStep(route, "deliver prompt", () =>
    deliverQueuedPrompt(
      services,
      fanout,
      routeState,
      config.id,
      agentId,
      queued.id,
      defaultPromptDelivery
    )
  )
  void drainPromptQueue(services, fanout, routeState, config.id, agentId).catch(() => undefined)
  return outcome.delivered
}

const startedAgent = (session: SessionSummary, placement: Placement) => ({
  agentId: session.id,
  title: session.title,
  projectId: session.projectId,
  ...placement
})

export const rolledBack = async (
  cause: unknown,
  created: ReadonlyArray<() => Promise<unknown>>
): Promise<unknown> => {
  const failures: Array<string> = []
  for (const step of created.toReversed()) {
    await withinCleanupDeadline(step).catch((cleanup: unknown) => {
      failures.push(messageOf(cleanup))
    })
  }
  if (failures.length === 0) return cause
  return new HttpFailure(
    500,
    `${messageOf(cause)} Cleaning up the partly started agent also failed: ${failures.join("; ")}`
  )
}

const withinCleanupDeadline = (step: () => Promise<unknown>): Promise<unknown> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("cleanup timed out")), AGENT_START_CLEANUP_MS)
    timer.unref()
  })
  return Promise.race([step(), deadline]).finally(() => clearTimeout(timer))
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
