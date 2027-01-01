import type {
  AgentRuntimeService,
  AgentSessionMetadata,
  SetGoalUpdate
} from "@codevisor/agent-runtime"
import type {
  HarnessUsageLimits,
  SessionGoal,
  SetGoalRequest,
  SetModeRequest
} from "@codevisor/api"
import { Effect } from "effect"

import type { ChatBinding, ChatBindings } from "./chat-bindings.js"
import type { ChatCommandsOptions } from "./chat-commands.js"
import { chatUsageLimits } from "./chat-usage-limits.js"

export interface ChatControlState {
  readonly metadata?: AgentSessionMetadata | undefined
  readonly modeId: string | undefined
  readonly goal: SessionGoal | null | undefined
}

export interface ChatControls {
  readonly state: (chatId: string, inspect?: boolean) => Promise<ChatControlState>
  readonly setMode: (chatId: string, request: SetModeRequest) => Promise<{ modeId: string }>
  readonly setGoal: (chatId: string, request: SetGoalRequest) => Promise<SessionGoal>
  readonly clearGoal: (chatId: string) => Promise<void>
  readonly usageLimits: (chatId: string) => Promise<HarnessUsageLimits>
}

interface ControlHost {
  readonly runtime: AgentRuntimeService
  readonly bindings: ChatBindings
  readonly account: ChatCommandsOptions["account"]
  readonly sessionRequest: ChatCommandsOptions["sessionRequest"]
  readonly assigned: (id: string) => Promise<ChatBinding>
  readonly open: (id: string, binding: ChatBinding, clearingGoal?: boolean) => Promise<string>
  readonly serialize: <T>(id: string, work: () => Promise<T>) => Promise<T>
  readonly saved: () => Promise<void>
}

type ControlResult = NonNullable<ChatBinding["controlResults"]>[number]
type Change = { modeId: string } | { goal: SessionGoal | null }

const recentResults = 32

export const chatControls = (host: ControlHost): ChatControls => {
  const { assigned, runtime, serialize, open } = host
  return {
    state: (id, inspect) =>
      serialize(id, async () => {
        const binding = await assigned(id)
        const { modeId, goal, agentSessionId } = binding
        let metadata = agentSessionId ? runtime.loadedAgentMetadata?.(agentSessionId) : undefined
        if (
          inspect &&
          !metadata &&
          (!agentSessionId || !runtime.loadedAgentSessionIds().includes(agentSessionId))
        ) {
          metadata = await inspectBinding(host, id, binding).catch(() => undefined)
        }
        return { modeId, goal, metadata }
      }),
    setMode: (id, request) => serialize(id, () => applyChatMode(host, id, request)),
    setGoal: (id, request) =>
      serialize(id, async () => {
        const binding = await assigned(id)
        const result = previousResult(binding, "goal", request.clientActionId)
        if (result && "goal" in result) return result.goal

        const sessionId = await open(id, binding)
        const goal = await Effect.runPromise(runtime.setGoal(sessionId, goalUpdate(request)))
        await remember(host, id, { goal }, request.clientActionId)
        return goal
      }),
    clearGoal: (id) =>
      serialize(id, async () => {
        const binding = await assigned(id)
        const loaded = runtime.loadedAgentSessionIds()
        const sessionId = await open(id, binding, true)
        try {
          await Effect.runPromise(runtime.clearGoal(sessionId))
        } catch (cause) {
          if (!loaded.includes(sessionId))
            await Effect.runPromise(runtime.closeAgentSession(sessionId)).catch(() => undefined)
          throw cause
        }
        await remember(host, id, { goal: null })
      }),
    usageLimits: async (id) => chatUsageLimits(host, id, await assigned(id))
  }
}

export const applyChatMode = async (
  host: ControlHost,
  id: string,
  { modeId, clientActionId }: SetModeRequest
) => {
  const binding = await host.assigned(id)
  const result = previousResult(binding, "modeId", clientActionId)
  if (result && "modeId" in result) return { modeId: result.modeId }

  const sessionId = await host.open(id, { ...binding, modeId })
  await Effect.runPromise(host.runtime.setMode(sessionId, modeId))
  await remember(host, id, { modeId }, clientActionId)
  return { modeId }
}

const goalUpdate = (request: SetGoalRequest): SetGoalUpdate => ({
  ...(request.objective === undefined ? {} : { objective: request.objective }),
  ...(request.status === undefined ? {} : { status: request.status }),
  ...("tokenBudget" in request ? { tokenBudget: request.tokenBudget ?? null } : {})
})

const previousResult = (
  binding: ChatBinding,
  key: "modeId" | "goal",
  clientActionId: string | undefined
) =>
  binding.controlResults?.findLast(
    (result) => key in result && result.clientActionId === clientActionId
  )

const remember = async (
  { bindings, saved }: ControlHost,
  id: string,
  change: Change,
  clientActionId?: string
) => {
  const binding = bindings.get(id)!
  const result = actionResult(change, clientActionId)
  if (result) {
    const controlResults = [...(binding.controlResults ?? []), result].slice(-recentResults)
    bindings.set(id, { ...binding, ...change, controlResults })
  } else {
    bindings.set(id, { ...binding, ...change })
  }
  await saved()
}

const actionResult = (change: Change, clientActionId?: string): ControlResult | undefined => {
  if (clientActionId === undefined) return undefined
  if ("modeId" in change) return { clientActionId, modeId: change.modeId }
  if (change.goal) return { clientActionId, goal: change.goal }
  return undefined
}

const inspectBinding = async (host: ControlHost, id: string, binding: ChatBinding) => {
  const account = await host.account?.(binding, id)
  return Effect.runPromise(
    host.runtime.inspectHarness(binding.harnessId, binding.cwd, account, binding.configSelections)
  )
}
