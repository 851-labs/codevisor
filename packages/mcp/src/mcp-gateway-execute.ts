import { TranscriptIOSBuild, type ExecutionJob, type SessionSummary } from "@codevisor/api"
import type {
  AutomationToolProvider,
  CodeExecutor,
  CodeToolCall,
  CodeToolInvoker
} from "@codevisor/automation"
import type { McpServerRecord } from "@codevisor/db"
import { Schema } from "effect"

import {
  makeExecuteTool,
  pollJobInstructions,
  runningJobFields,
  type ExecuteArgs,
  type ExecuteCall,
  type ExecuteSession
} from "./gateway-execute-core.js"
import { gatewayToolError } from "./gateway-tool-error.js"
import { withCallerDefaults } from "./mcp-gateway-agent-start.js"
import type { makeGatewayDispatch } from "./mcp-gateway-dispatch.js"
import {
  executionArgsHash,
  makeExecutionRecorder,
  type ExecutionRecorder
} from "./mcp-gateway-execution.js"
import type { ExecutionJobs, ExecutionRun } from "./mcp-gateway-jobs.js"
import { makeExecutionSteps } from "./mcp-gateway-steps.js"
import type { GatewayRuntime } from "./mcp-gateway.js"
import { isRecord } from "./mcp-guards.js"
import type { GatewayCallContext, GatewayOrigin, McpManagerConfig } from "./mcp-manager-types.js"
import { run, type UpstreamConnection } from "./mcp-support.js"

type GatewayDispatch = ReturnType<typeof makeGatewayDispatch>

export interface ExecuteToolDeps {
  readonly automationProviders: ReadonlyMap<string, AutomationToolProvider>
  readonly codeExecutor: CodeExecutor
  readonly config: McpManagerConfig
  readonly connectUpstream: (id: string) => Promise<UpstreamConnection>
  readonly dispatch: Pick<
    GatewayDispatch,
    "invokeGatewayTool" | "invokeOnMachine" | "newArtifactCollector"
  >
  readonly jobs: ExecutionJobs
  readonly openBrowserSessionTabs: (sessionId: string, projectId?: string) => Promise<string>
  readonly record: (id: string) => Promise<McpServerRecord>
  readonly selfMachine: { readonly id: string; readonly name: string }
  readonly turnClientId: (sessionId: string) => string | undefined
}

const stillRunningText = (job: ExecutionJob, runtime: GatewayRuntime): string =>
  JSON.stringify({
    ...runningJobFields(job),
    outputPath: job.outputPath,
    next: `This call is still running in the background as job ${job.jobId}; nothing was cancelled. ${whenJobFinishes(job, runtime)} Live output is appended to outputPath.`
  })

const whenJobFinishes = (job: ExecutionJob, runtime: GatewayRuntime): string => {
  if (runtime.client !== undefined) return pollJobInstructions(job.jobId)
  const jobTool = (action: string) => `jobs.${action}({ jobId: "${job.jobId}" })`
  return (
    `When it finishes, Codevisor sends you a hidden <codevisor-event type="execution.job_finished"> ` +
    "message with its result, so you can end your turn instead of waiting. To check sooner, run " +
    `execute with ${jobTool("wait")} (it waits within that call's budget) or ${jobTool("get")}; ` +
    `${jobTool("cancel")} stops it.`
  )
}

export const makeExecuteHandler = (deps: ExecuteToolDeps) => {
  const executeTool = makeExecuteTool(deps)
  return (runtime: GatewayRuntime) =>
    executeTool({
      sessionId: runtime.sessionId,
      stillRunning: (job) => stillRunningText(job, runtime),
      beginCall: (args, execution) => makeExecuteCall(deps, runtime, args, execution)
    } satisfies ExecuteSession)
}

const executionRecorder = (runtime: GatewayRuntime, args: ExecuteArgs): ExecutionRecorder =>
  makeExecutionRecorder({
    sink: runtime.sink,
    sessionId: runtime.sessionId,
    argsHash: executionArgsHash({
      code: args.code,
      description: args.description,
      ...(args.timeout_ms === undefined ? {} : { timeout_ms: args.timeout_ms })
    }),
    description: args.description
  })

const makeExecuteCall = (
  deps: ExecuteToolDeps,
  runtime: GatewayRuntime,
  executeArgs: ExecuteArgs,
  execution: ExecutionRun
): ExecuteCall => {
  const { sessionId, projectId } = runtime
  const recorder = executionRecorder(runtime, executeArgs)
  const steps = makeExecutionSteps({
    recorder,
    collector: deps.dispatch.newArtifactCollector(),
    record: deps.record,
    automationProviders: deps.automationProviders,
    connectUpstream: deps.connectUpstream
  })
  const clientId = deps.turnClientId(sessionId)
  const origin = callOrigin(deps, runtime, clientId)
  const callContext: GatewayCallContext = {
    sessionId,
    ...(projectId === undefined ? {} : { projectId }),
    origin
  }
  const remoteOrigin = titledOrigin(deps, origin)
  let usedBrowser = false

  const invokeLocally = (path: string, args: unknown): Promise<unknown> =>
    deps.dispatch.invokeGatewayTool(callContext, path, args, {
      artifacts: steps.artifacts,
      signal: execution.signal,
      deadline: execution.deadline(),
      onBrowser: () => {
        usedBrowser = true
      },
      onBrowserPage: steps.onBrowserPage,
      onComputerApp: steps.onComputerApp,
      onIOSBuild: (build) => showIOSBuild(runtime, build),
      onAppView: recorder.app
    })

  const invoke = async ({ path, args, target }: CodeToolCall): Promise<unknown> => {
    const machine = remoteTarget(deps, target)
    const settle = await steps.begin(path, {
      internal: target?.internal === true,
      local: machine === undefined,
      ...(machine === undefined ? {} : { machine: machine.machineName ?? machine.machine })
    })
    try {
      let value: unknown
      if (machine === undefined) {
        value = await invokeLocally(path, args)
      } else {
        value = await deps.dispatch.invokeOnMachine(
          machine,
          path,
          await withCallerDefaults(deps.config.db, runtime, path, args),
          await remoteOrigin(),
          execution.signal
        )
        if (path === iosDistributePath) value = await showRemoteIOSBuild(runtime, value)
      }
      await settle({ ok: true, value })
      return value
    } catch (cause) {
      const error = gatewayToolError(cause)
      await settle({ ok: false, error: error.message })
      throw error
    }
  }

  const invoker: CodeToolInvoker = { invoke }

  return {
    invoker,
    context: {
      machine: deps.selfMachine,
      ...(clientId === undefined ? {} : { originClientId: clientId })
    },
    status: recorder.status,
    finish: recorder.finish,
    content: () => steps.artifacts.content,
    failureNote: async () => (usedBrowser ? deps.openBrowserSessionTabs(sessionId, projectId) : "")
  }
}

const iosDistributePath = "codevisor.ios.distribute"

const showIOSBuild = async (runtime: GatewayRuntime, build: TranscriptIOSBuild): Promise<void> => {
  if (!runtime.sink) throw new Error("Open a project chat to show the iPhone download.")
  await runtime.sink({
    kind: "session.output",
    subjectId: runtime.sessionId,
    payload: { sessionUpdate: "ios_build", build }
  })
}

const isIOSBuild = Schema.is(TranscriptIOSBuild)

const showRemoteIOSBuild = async (runtime: GatewayRuntime, answer: unknown): Promise<unknown> => {
  if (!isRecord(answer) || !isIOSBuild(answer.card))
    throw new Error("The other Mac didn't return the iPhone download.")
  await showIOSBuild(runtime, answer.card)
  return answer.result
}

const callOrigin = (
  deps: ExecuteToolDeps,
  runtime: GatewayRuntime,
  clientId: string | undefined
): GatewayOrigin => ({
  machineId: deps.selfMachine.id,
  machineName: deps.selfMachine.name,
  sessionId: runtime.sessionId,
  ...(runtime.client === undefined ? {} : { sessionTitle: runtime.client.name }),
  ...(clientId === undefined ? {} : { clientId })
})

const titledOrigin = (deps: ExecuteToolDeps, origin: GatewayOrigin) => {
  let titled: Promise<GatewayOrigin> | undefined
  return (): Promise<GatewayOrigin> => {
    titled ??= describedOrigin(deps, origin)
    return titled
  }
}

const describedOrigin = async (
  deps: ExecuteToolDeps,
  origin: GatewayOrigin
): Promise<GatewayOrigin> => {
  const sessionId = origin.sessionId!
  const session = await run(deps.config.db.getSessionSummary(sessionId)).catch(() => undefined)
  if (session === undefined) return origin
  const bot = await run(deps.config.db.findBotOwning({ sessionId: session.id }))
  const isBotChat = bot?.sessionId.toLowerCase() === session.id.toLowerCase()
  return {
    ...origin,
    sessionTitle: session.title,
    ...(session.harnessId === "" ? {} : { sessionHarnessId: session.harnessId }),
    ...(isBotChat ? { botId: bot.id } : {}),
    ...starterOf(session, origin.machineId)
  }
}

const starterOf = (
  session: SessionSummary,
  machineId: string
): Pick<GatewayOrigin, "createdByAgentId" | "createdByAgentMachineId"> => {
  if (session.createdByAgentId === undefined || session.isDetached === true) return {}
  return {
    createdByAgentId: session.createdByAgentId,
    createdByAgentMachineId: session.createdByAgentMachineId ?? machineId
  }
}

const remoteTarget = (
  deps: ExecuteToolDeps,
  target: CodeToolCall["target"]
): { readonly machine: string; readonly machineName?: string } | undefined => {
  if (target?.machine === undefined || target.machine === deps.selfMachine.id) return undefined
  return {
    machine: target.machine,
    ...(target.machineName === undefined ? {} : { machineName: target.machineName })
  }
}
