import type {
  AgentRuntimeError,
  AgentRuntimeService,
  CreateSessionOptions,
  HarnessAccountContext,
  RuntimeEventSink
} from "@codevisor/agent-runtime"
import { Effect } from "effect"

import type {
  AgentMethod,
  ParamsOf,
  ResultOf,
  WireAccount,
  WireSessionOptions
} from "./protocol.js"
import type { ServiceMethodContext } from "./runner-service-methods.js"
import { terminalMethods, type TerminalMethodContext } from "./runner-terminal-methods.js"

export interface MethodContext extends TerminalMethodContext, ServiceMethodContext {
  readonly runtime: AgentRuntimeService
  readonly account: (wire: WireAccount | undefined) => HarnessAccountContext | undefined
  readonly sink: (route: string) => RuntimeEventSink
  readonly answering: (agentSessionId: string, answerKey: string) => () => void
  readonly sessionOptions: (
    wire: WireSessionOptions | undefined
  ) => CreateSessionOptions | undefined
}

type Method<M extends AgentMethod> = (
  context: MethodContext,
  params: ParamsOf<M>
) => Effect.Effect<ResultOf<M>, AgentRuntimeError>

const agentMethods: { readonly [M in AgentMethod]: Method<M> } = {
  discoverHarnesses: ({ runtime }) => runtime.discoverHarnesses,
  refreshEnvironment: ({ runtime }) => runtime.refreshEnvironment,
  refreshHarnessVersions: ({ runtime }, { harnessIds }) =>
    runtime.refreshHarnessVersions(harnessIds),
  listAgentSessions: (context, { harnessId, account, options }) =>
    context.runtime.listAgentSessions(harnessId, context.account(account), options),
  placeConfigValue: ({ runtime }, { harnessId, option, value }) =>
    runtime.placeConfigValue(harnessId, option, value),
  readHarnessUsageLimits: (context, { harnessId, cwd, account }) =>
    context.runtime.readHarnessUsageLimits(harnessId, cwd, context.account(account)),
  createAgentSession: (context, params) =>
    context.runtime.createAgentSession(
      params.harnessId,
      params.cwd,
      context.sink(params.events),
      context.account(params.account),
      params.toolGateway,
      context.sessionOptions(params.sessionOptions)
    ),
  loadAgentSession: (context, params) =>
    context.runtime.loadAgentSession(
      params.harnessId,
      params.agentSessionId,
      params.cwd,
      context.sink(params.events),
      context.account(params.account),
      params.toolGateway,
      context.sessionOptions(params.sessionOptions)
    ),
  inspectHarness: (context, { harnessId, cwd, account, configSelections }) =>
    context.runtime.inspectHarness(harnessId, cwd, context.account(account), configSelections),
  readHarnessFingerprint: (context, { harnessId, cwd, account }) =>
    context.runtime.readHarnessFingerprint(harnessId, cwd, context.account(account)),
  prompt: ({ runtime, answering }, { sessionId, input, answerKey }) => {
    if (answerKey === undefined) return runtime.prompt(sessionId, input)
    const stop = answering(sessionId, answerKey)
    return runtime.prompt(sessionId, input).pipe(Effect.ensuring(Effect.sync(stop)))
  },
  steer: ({ runtime }, { sessionId, input, steerId }) =>
    runtime.steer?.(sessionId, input, steerId) ?? Effect.succeed(false),
  cancel: ({ runtime }, { sessionId, forRestart }) =>
    runtime.cancel(sessionId, { forRestart: forRestart === true }),
  interruptStep: ({ runtime }, { sessionId }) =>
    runtime.interruptStep?.(sessionId) ?? Effect.succeed(false),
  withdrawSteer: ({ runtime }, { sessionId, steerId }) =>
    runtime.withdrawSteer?.(sessionId, steerId) ?? Effect.succeed(false),
  pauseForRestart: ({ runtime }, { sessionId }) =>
    runtime.pauseForRestart?.(sessionId) ?? runtime.cancel(sessionId),
  closeAgentSession: ({ runtime }, { sessionId, forRestart }) =>
    runtime.closeAgentSession(sessionId, { forRestart: forRestart === true }),
  setMode: ({ runtime }, { sessionId, modeId }) => runtime.setMode(sessionId, modeId),
  setConfigOption: ({ runtime }, { sessionId, configId, value }) =>
    runtime.setConfigOption(sessionId, configId, value),
  setGoal: ({ runtime }, { sessionId, update }) => runtime.setGoal(sessionId, update),
  clearGoal: ({ runtime }, { sessionId }) => runtime.clearGoal(sessionId),
  answerQuestion: ({ runtime }, { sessionId, questionId, answer }) =>
    runtime.answerQuestion(sessionId, questionId, answer),
  replyToQuestion: ({ runtime }, { sessionId, questionId, reply }) =>
    runtime.replyToQuestion(sessionId, questionId, reply),
  readSessionContext: ({ runtime }, { sessionId }) => runtime.readSessionContext(sessionId),
  stopTask: ({ runtime }, { sessionId, taskId }) => runtime.stopTask(sessionId, taskId),
  readTaskOutput: ({ runtime }, { sessionId, taskId, lineLimit }) =>
    runtime.readTaskOutput(sessionId, taskId, lineLimit),
  probeHarnessAuth: (context, { harnessId, account }) =>
    context.runtime.probeHarnessAuth(harnessId, context.account(account)),
  authenticateHarness: (context, { harnessId, methodId, account }) =>
    context.runtime.authenticateHarness(harnessId, methodId, context.account(account)),
  logoutHarness: (context, { harnessId, account }) =>
    context.runtime.logoutHarness(harnessId, context.account(account))
}

export const runnerMethods = { ...agentMethods, ...terminalMethods }
