import type { AgentRuntimeService, RuntimeEventSink } from "@codevisor/agent-runtime"
import {
  CHOSEN_MODE,
  isRecord,
  RunnerChatStartCommand,
  SessionGoal,
  type AgentStarter
} from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect, Schema } from "effect"

import type { ChatBinding, ChatBindings } from "./chat-bindings.js"
import type { ChatCommandsOptions } from "./chat-commands.js"

type Start = typeof RunnerChatStartCommand.Type
type SessionStart = Pick<Start, "configSelections">

export const bindingFor = (start: Start): ChatBinding => ({
  assignmentId: start.commandId,
  harnessId: start.harnessId,
  cwd: start.cwd,
  ...(start.configSelections === undefined ? {} : { configSelections: start.configSelections })
})

export const startChoices = ({ configSelections, modeId }: ChatBinding): SessionStart =>
  modeId === undefined
    ? { ...(configSelections && { configSelections }) }
    : { configSelections: { ...configSelections, [CHOSEN_MODE]: modeId } }

export const starterIn =
  (bindings: ChatBindings) =>
  (chatId: string): AgentStarter | undefined => {
    const binding = bindings.chatOf(chatId)
    return binding && { harnessId: binding.harnessId, ...startChoices(binding) }
  }

export const assignedChat =
  (bindings: ChatBindings, request: ChatCommandsOptions["sessionRequest"]) =>
  async (id: string, expected?: Start): Promise<ChatBinding> => {
    if (!request) {
      const current = bindings.get(id)
      if (expected) return forAssignment(expected, current)
      if (current) return current
      throw new HttpFailure(404, "No such chat on this runner")
    }

    const { start, modeId, goal, hasHistory } = decodeControls(await request(id, "controls", ""))
    if (expected && expected.commandId !== start.commandId)
      throw new HttpFailure(409, "This chat moved to a different runner")

    const binding = forAssignment(start, bindings.get(id))
    const needsRecap = hasHistory && !binding.agentSessionId
    return {
      ...(modeId && { modeId }),
      ...binding,
      goal: binding.goal === undefined ? goal : binding.goal,
      ...(needsRecap && { needsRecap: true })
    }
  }

export const observeControls =
  (bindings: ChatBindings, chatId: string, deliver: RuntimeEventSink): RuntimeEventSink =>
  (event) => {
    const sent = deliver(event)
    if (event.kind !== "session.updated" || !isRecord(event.payload)) return sent
    const current = bindings.get(chatId)
    if (!current || current.agentSessionId !== event.subjectId) return sent
    const change = controlChange(event.payload)
    if (change) bindings.set(chatId, { ...current, ...change })
    return sent
  }

export const restoreSettings = async (
  runtime: AgentRuntimeService,
  binding: ChatBinding,
  id: string,
  clearingGoal: boolean
) => {
  const goal = binding.goal
  if (clearingGoal || !goal || goal.status === "complete") return
  if (binding.harnessId === "claude-code") return restoreClaudeGoal(runtime, id, goal)

  const { objective, status, tokenBudget } = goal
  await Effect.runPromise(runtime.setGoal(id, { objective, status, tokenBudget }))
}

const restoreClaudeGoal = async (runtime: AgentRuntimeService, id: string, goal: SessionGoal) => {
  if (goal.status !== "active" && goal.status !== "paused") return
  await Effect.runPromise(runtime.setGoal(id, { objective: goal.objective }))
  if (goal.status === "paused") await Effect.runPromise(runtime.setGoal(id, { status: "paused" }))
}

const forAssignment = (start: Start, current: ChatBinding | undefined): ChatBinding => {
  const matches =
    current?.assignmentId === start.commandId &&
    current.harnessId === start.harnessId &&
    current.cwd === start.cwd
  if (!matches) return bindingFor(start)
  return { ...current, ...bindingFor(start) }
}

const controlChange = (payload: Record<string, unknown>) => {
  const mode = typeof payload.modeId === "string" ? { modeId: payload.modeId } : undefined
  if (payload.goalCleared === true) return { ...mode, goal: null }
  if (isGoal(payload.goal)) return { ...mode, goal: payload.goal }
  return mode
}

const isGoal = Schema.is(SessionGoal)
const decodeControls = Schema.decodeUnknownSync(
  Schema.Struct({
    start: RunnerChatStartCommand,
    hasHistory: Schema.Boolean,
    modeId: Schema.NullOr(Schema.String),
    goal: Schema.NullOr(SessionGoal)
  })
)
