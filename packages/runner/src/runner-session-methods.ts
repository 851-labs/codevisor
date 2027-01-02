import {
  normalizePromptInput,
  type AgentRuntimeError,
  type AgentRuntimeService
} from "@codevisor/agent-runtime"
import type { Effect } from "effect"

import type { ParamsOf, ResultOf, RunnerMethod } from "./protocol.js"
import type { Holder } from "./runner-refs.js"

export type RunnerCall = <M extends RunnerMethod>(
  method: M,
  params: (holder: Holder) => ParamsOf<M>
) => Effect.Effect<ResultOf<M>, AgentRuntimeError>

type SessionMethods = Omit<
  AgentRuntimeService,
  | "catalog"
  | "discoverHarnesses"
  | "refreshEnvironment"
  | "refreshHarnessVersions"
  | "loadedAgentSessionIds"
  | "loadedAgentSessions"
>

export const runnerSessionMethods = (call: RunnerCall): SessionMethods => ({
  listAgentSessions: (harnessId, account, options) =>
    call("listAgentSessions", (hold) => ({
      harnessId,
      ...accountField(hold.account(account)),
      ...(options === undefined ? {} : { options })
    })),
  placeConfigValue: (harnessId, option, value) =>
    call("placeConfigValue", () => ({ harnessId, option, value })),
  readHarnessUsageLimits: (harnessId, cwd, account) =>
    call("readHarnessUsageLimits", (hold) => ({
      harnessId,
      cwd,
      ...accountField(hold.account(account))
    })),
  createAgentSession: (harnessId, cwd, sink, account, toolGateway, sessionOptions) =>
    call("createAgentSession", (hold) => ({
      harnessId,
      cwd,
      events: hold.route(sink),
      ...accountField(hold.account(account)),
      ...(toolGateway === undefined ? {} : { toolGateway }),
      ...sessionOptionsField(hold.sessionOptions(sessionOptions))
    })),
  loadAgentSession: (harnessId, agentSessionId, cwd, sink, account, toolGateway, sessionOptions) =>
    call("loadAgentSession", (hold) => ({
      harnessId,
      agentSessionId,
      cwd,
      events: hold.route(sink),
      ...accountField(hold.account(account)),
      ...(toolGateway === undefined ? {} : { toolGateway }),
      ...sessionOptionsField(hold.sessionOptions(sessionOptions))
    })),
  inspectHarness: (harnessId, cwd, account, configSelections) =>
    call("inspectHarness", (hold) => ({
      harnessId,
      cwd,
      ...accountField(hold.account(account)),
      ...(configSelections === undefined ? {} : { configSelections })
    })),
  readHarnessFingerprint: (harnessId, cwd, account) =>
    call("readHarnessFingerprint", (hold) => ({
      harnessId,
      cwd,
      ...accountField(hold.account(account))
    })),
  prompt: (sessionId, input) =>
    call("prompt", (hold) => ({
      sessionId,
      input: normalizePromptInput(input),
      answerKey: hold.answerKey()
    })),
  steer: (sessionId, input, steerId) =>
    call("steer", () => ({
      sessionId,
      input: normalizePromptInput(input),
      ...(steerId === undefined ? {} : { steerId })
    })),
  cancel: (sessionId, options) => call("cancel", () => ({ sessionId, ...options })),
  interruptStep: (sessionId) => call("interruptStep", () => ({ sessionId })),
  withdrawSteer: (sessionId, steerId) => call("withdrawSteer", () => ({ sessionId, steerId })),
  pauseForRestart: (sessionId) => call("pauseForRestart", () => ({ sessionId })),
  closeAgentSession: (sessionId, options) =>
    call("closeAgentSession", () => ({ sessionId, ...options })),
  setMode: (sessionId, modeId) => call("setMode", () => ({ sessionId, modeId })),
  setConfigOption: (sessionId, configId, value) =>
    call("setConfigOption", () => ({ sessionId, configId, value })),
  setGoal: (sessionId, update) => call("setGoal", () => ({ sessionId, update })),
  clearGoal: (sessionId) => call("clearGoal", () => ({ sessionId })),
  answerQuestion: (sessionId, questionId, answer) =>
    call("answerQuestion", () => ({ sessionId, questionId, answer })),
  replyToQuestion: (sessionId, questionId, reply) =>
    call("replyToQuestion", () => ({ sessionId, questionId, reply: normalizePromptInput(reply) })),
  readSessionContext: (sessionId) => call("readSessionContext", () => ({ sessionId })),
  stopTask: (sessionId, taskId) => call("stopTask", () => ({ sessionId, taskId })),
  readTaskOutput: (sessionId, taskId, lineLimit) =>
    call("readTaskOutput", () => ({ sessionId, taskId, lineLimit })),
  probeHarnessAuth: (harnessId, account) =>
    call("probeHarnessAuth", (hold) => ({ harnessId, ...accountField(hold.account(account)) })),
  authenticateHarness: (harnessId, methodId, account) =>
    call("authenticateHarness", (hold) => ({
      harnessId,
      methodId,
      ...accountField(hold.account(account))
    })),
  logoutHarness: (harnessId, account) =>
    call("logoutHarness", (hold) => ({ harnessId, ...accountField(hold.account(account)) }))
})

const accountField = <Account>(account: Account | undefined) =>
  account === undefined ? {} : { account }

const sessionOptionsField = <Options>(sessionOptions: Options | undefined) =>
  sessionOptions === undefined ? {} : { sessionOptions }
