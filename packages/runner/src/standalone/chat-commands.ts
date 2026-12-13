import type { AgentRuntimeService, RuntimeEventSink } from "@codevisor/agent-runtime"
import { runnerChatCommandId, type RunnerChatCommand } from "@codevisor/api"
import { Effect } from "effect"

import type { ChatBinding, ChatBindings } from "./chat-bindings.js"

export interface ChatCommandsOptions {
  readonly runtime: AgentRuntimeService
  readonly bindings: ChatBindings
  readonly sink: (chatId: string) => RuntimeEventSink
  readonly log: (line: string) => void
}

export interface ChatCommands {
  readonly run: (chatId: string, command: RunnerChatCommand) => Promise<void>
  readonly settleLostTurns: () => Promise<void>
  readonly idle: () => Promise<void>
}

export const makeChatCommands = ({
  runtime,
  bindings,
  sink,
  log
}: ChatCommandsOptions): ChatCommands => {
  const turns = new Set<Promise<void>>()
  const chatTails = new Map<string, Promise<void>>()

  const bound = (chatId: string): ChatBinding => {
    const binding = bindings.get(chatId)
    if (binding === undefined) throw new Error(`This runner hasn't started chat ${chatId}`)
    return binding
  }

  const loaded = async (chatId: string): Promise<string> => {
    const binding = bound(chatId)
    const options =
      binding.configSelections === undefined
        ? undefined
        : { configSelections: binding.configSelections }
    if (binding.agentSessionId === undefined) {
      const agentSessionId = await Effect.runPromise(
        runtime.createAgentSession(
          binding.harnessId,
          binding.cwd,
          sink(chatId),
          undefined,
          undefined,
          options
        )
      )
      bindings.set(chatId, { ...bound(chatId), agentSessionId })
      return agentSessionId
    }
    if (runtime.loadedAgentSessionIds().includes(binding.agentSessionId))
      return binding.agentSessionId
    const metadata = await Effect.runPromise(
      runtime.loadAgentSession(
        binding.harnessId,
        binding.agentSessionId,
        binding.cwd,
        sink(chatId),
        undefined,
        undefined,
        options
      )
    )
    return metadata.sessionId
  }

  const runTurn = (
    chatId: string,
    agentSessionId: string,
    promptId: string,
    text: string
  ): void => {
    bindings.set(chatId, { ...bound(chatId), promptId })
    const turn = Effect.runPromise(runtime.prompt(agentSessionId, { text }))
      .then(
        () => undefined,
        (cause: unknown) => log(`Chat ${chatId}'s turn failed: ${messageOf(cause)}`)
      )
      .finally(() => {
        const binding = bindings.get(chatId)
        if (binding?.promptId === promptId) {
          const { promptId: _finished, ...rest } = binding
          bindings.set(chatId, rest)
        }
        turns.delete(turn)
      })
    turns.add(turn)
  }

  const apply = async (chatId: string, command: RunnerChatCommand): Promise<void> => {
    if (command.type === "start") {
      if (bindings.get(chatId) !== undefined) return
      bindings.set(chatId, {
        harnessId: command.harnessId,
        cwd: command.cwd,
        ...(command.configSelections === undefined
          ? {}
          : { configSelections: command.configSelections })
      })
      await loaded(chatId)
      return
    }
    const agentSessionId = await loaded(chatId)
    switch (command.type) {
      case "prompt":
        runTurn(chatId, agentSessionId, command.promptId, command.text)
        return
      case "steer":
        await Effect.runPromise(
          runtime.steer?.(agentSessionId, { text: command.text }, command.steerId) ??
            Effect.succeed(false)
        )
        return
      case "cancel":
        await Effect.runPromise(runtime.cancel(agentSessionId))
        return
      case "answer":
        await Effect.runPromise(
          runtime.answerQuestion(agentSessionId, command.questionId, {
            outcome: command.outcome,
            ...(command.answers === undefined ? {} : { answers: command.answers })
          })
        )
        return
      case "setMode":
        await Effect.runPromise(runtime.setMode(agentSessionId, command.modeId))
        return
      case "close":
        await Effect.runPromise(runtime.closeAgentSession(agentSessionId))
    }
  }

  return {
    run: (chatId, command) => {
      const key = `${chatId}:${command.type}:${runnerChatCommandId(command)}`
      const tail = (chatTails.get(chatId) ?? Promise.resolve()).then(async () => {
        if (bindings.handled(key)) return
        await apply(chatId, command)
        bindings.markHandled(key)
      })
      const settled = tail.catch(() => undefined)
      chatTails.set(chatId, settled)
      return tail
    },
    settleLostTurns: async () => {
      for (const [chatId, binding] of bindings.all()) {
        if (binding.promptId === undefined) continue
        log(`Chat ${chatId}'s turn was cut off when the runner stopped`)
        await sink(chatId)({
          kind: "session.updated",
          subjectId: binding.agentSessionId ?? chatId,
          payload: { stopReason: "end_turn", stopKind: "interrupted" }
        })
        const { promptId: _lost, ...rest } = binding
        bindings.set(chatId, rest)
      }
    },
    idle: async () => {
      await Promise.all(turns)
    }
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
