import type {
  AgentRuntimeService,
  CreateSessionOptions,
  RuntimeEvent
} from "@codevisor/agent-runtime"
import { chosenMode } from "@codevisor/api"
import { Effect } from "effect"

import { idleRuntime } from "../test-support.js"
import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands, type ChatCommandsOptions } from "./chat-commands.js"

export const recordingRuntime = () => {
  const calls: Array<string> = []
  const loaded = new Set<string>()
  const turns: Array<() => void> = []
  const runtime: AgentRuntimeService = {
    ...idleRuntime(),
    createAgentSession: (harnessId, cwd, _sink, _account, _gateway, options) =>
      Effect.sync(() => {
        calls.push(`create ${harnessId} ${cwd}${inMode(options)}`)
        loaded.add("agent-1")
        return "agent-1"
      }),
    loadAgentSession: (_harnessId, agentSessionId, _cwd, _sink, _account, _gateway, options) =>
      Effect.sync(() => {
        calls.push(`load ${agentSessionId}${inMode(options)}`)
        loaded.add(agentSessionId)
        return { sessionId: agentSessionId, configOptions: [] }
      }),
    loadedAgentSessionIds: () => [...loaded],
    prompt: (sessionId, input) =>
      Effect.promise(
        () =>
          new Promise((resolve) => {
            calls.push(`prompt ${sessionId} ${typeof input === "string" ? input : input.text}`)
            turns.push(() => resolve({ stopReason: "end_turn" }))
          })
      ),
    steer: (sessionId, input, steerId) =>
      Effect.sync(() => {
        calls.push(
          `steer ${sessionId} ${typeof input === "string" ? input : input.text} ${String(steerId)}`
        )
        return true
      }),
    setConfigOption: (id, key, value) =>
      Effect.sync(() => {
        calls.push(`config ${id} ${key} ${value}`)
        return []
      }),
    cancel: (sessionId) =>
      Effect.sync(() => {
        calls.push(`cancel ${sessionId}`)
        return { runtimeState: "reusable" as const }
      }),
    answerQuestion: (sessionId, questionId, answer) =>
      Effect.sync(() => {
        calls.push(`answer ${sessionId} ${questionId} ${answer.outcome}`)
      }),
    setMode: (sessionId, modeId) =>
      Effect.sync(() => {
        calls.push(`mode ${sessionId} ${modeId}`)
      }),
    closeAgentSession: (sessionId) =>
      Effect.sync(() => {
        calls.push(`close ${sessionId}`)
      })
  }
  return { runtime, calls, finishTurn: () => turns.shift()?.() }
}

const inMode = (options: CreateSessionOptions | undefined): string => {
  const mode = chosenMode(options?.configSelections)
  return mode === undefined ? "" : ` in ${mode}`
}

export const commandsFor = (
  directory: string,
  runtime: AgentRuntimeService,
  recover: ChatCommandsOptions["recover"] = async () => undefined,
  attachments?: ChatCommandsOptions["attachments"]
) => {
  const events: Array<readonly [string, RuntimeEvent]> = []
  const activity: Array<boolean> = []
  const bindings = openChatBindings(directory)
  const commands = makeChatCommands({
    runtime,
    bindings,
    recover,
    attachments,
    activity: (running) => activity.push(running),
    sink: (chatId) => (event) => {
      events.push([chatId, event])
    },
    log: () => undefined
  })
  return { commands, bindings, events, activity }
}
