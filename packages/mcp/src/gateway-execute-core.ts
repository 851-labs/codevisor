import type { ExecutionJob } from "@codevisor/api"
import type {
  CodeExecutionContext,
  CodeExecutor,
  CodeToolInvoker
} from "@codevisor/automation/code-execution"
import type { CallToolResult } from "@modelcontextprotocol/server"

import { EXECUTE_DEFAULT_TIMEOUT_MS } from "./mcp-gateway-execution.js"
import type { ExecutionJobs, ExecutionRun, RunOutcome } from "./mcp-gateway-jobs.js"
import { sandboxOutputContent } from "./mcp-sandbox-results.js"

export interface ExecuteArgs {
  readonly code: string
  readonly description: string
  readonly timeout_ms?: number | undefined
}

export interface ExecuteCall {
  readonly invoker: CodeToolInvoker
  readonly context: CodeExecutionContext
  readonly status?: (text: string) => void
  readonly finish: (error?: string) => Promise<void>
  readonly content?: () => CallToolResult["content"]
  readonly failureNote?: () => Promise<string>
}

export interface ExecuteSession {
  readonly sessionId: string
  readonly stillRunning: (job: ExecutionJob) => string
  readonly beginCall: (args: ExecuteArgs, execution: ExecutionRun) => ExecuteCall
}

export interface ExecuteCoreDeps {
  readonly codeExecutor: CodeExecutor
  readonly jobs: ExecutionJobs
}

export interface ExecuteRequestContext {
  readonly mcpReq: { readonly signal: AbortSignal }
}

export const runningJobFields = (job: ExecutionJob) => ({
  status: "running" as const,
  jobId: job.jobId,
  elapsedMs: job.elapsedMs,
  running: job.running,
  ...(job.progress === undefined ? {} : { progress: job.progress }),
  logs: job.logs
})

export const pollJobInstructions = (jobId: string): string => {
  const jobTool = (action: string) => `jobs.${action}({ jobId: "${jobId}" })`
  return (
    `Run execute with ${jobTool("wait")} to wait for its result (it waits within that call's budget; call it again to keep waiting) ` +
    `or ${jobTool("get")} to check it; ${jobTool("cancel")} stops it.`
  )
}

export const makeExecuteTool =
  (deps: ExecuteCoreDeps) =>
  (session: ExecuteSession) =>
  async (args: ExecuteArgs, ctx: ExecuteRequestContext): Promise<CallToolResult> => {
    const execution = deps.jobs.begin({
      sessionId: session.sessionId,
      description: args.description,
      timeoutMs: args.timeout_ms ?? EXECUTE_DEFAULT_TIMEOUT_MS,
      requestSignal: ctx.mcpReq.signal
    })
    const call = session.beginCall(args, execution)
    const outcome = await execution.outcome(
      deps.codeExecutor.execute(args.code, tracked(call.invoker, execution), {
        signal: execution.signal,
        onStatus: (text) => {
          call.status?.(text)
          execution.status(text)
        },
        onLog: execution.log,
        context: call.context
      })
    )
    if (outcome.kind === "detached") return detached(call, session, outcome.job)
    return finished(call, outcome)
  }

const tracked = (invoker: CodeToolInvoker, execution: ExecutionRun): CodeToolInvoker => ({
  invoke: async (call) => {
    const untrack = execution.track(call.path)
    try {
      return await invoker.invoke(call)
    } finally {
      untrack()
    }
  }
})

const detached = async (
  call: ExecuteCall,
  session: ExecuteSession,
  job: ExecutionJob
): Promise<CallToolResult> => {
  call.status?.(`Still running in the background as job ${job.jobId}`)
  await call.finish()
  return {
    content: [{ type: "text", text: session.stillRunning(job) }]
  }
}

const finished = async (
  call: ExecuteCall,
  outcome: Extract<RunOutcome, { kind: "finished" }>
): Promise<CallToolResult> => {
  const error = outcome.stopped ?? outcome.result.error
  if (error !== undefined) {
    await call.finish(error)
    const note = (await call.failureNote?.().catch(() => "")) ?? ""
    return { isError: true, content: [{ type: "text", text: `${error}${note}` }] }
  }
  await call.finish()
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ result: outcome.result.result, logs: outcome.result.logs })
      },
      ...sandboxOutputContent(outcome.result.output),
      ...(call.content?.() ?? [])
    ]
  }
}
