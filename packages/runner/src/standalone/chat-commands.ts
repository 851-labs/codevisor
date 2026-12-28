import {
  AgentRuntimeError,
  type AgentRuntimeService,
  type PromptAttachmentInput,
  type HarnessAccountContext,
  type ToolGatewayConfig,
  type RuntimeEventSink
} from "@codevisor/agent-runtime"
import {
  runnerChatCommandId,
  type RunnerChatCommand,
  type AttachmentRef,
  type RunnerChatRecovery
} from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect } from "effect"

import type { ChatBinding, ChatBindings } from "./chat-bindings.js"
import { chatHandoff } from "./chat-handoff.js"
import { liveDelivery, type LiveDelivery } from "./live-delivery.js"

export interface ChatCommandsOptions {
  readonly saved?: () => Promise<void>
  readonly attachments?:
    | ((refs: ReadonlyArray<AttachmentRef>) => Promise<ReadonlyArray<PromptAttachmentInput>>)
    | undefined
  readonly account?:
    | ((binding: ChatBinding, chatId: string) => Promise<HarnessAccountContext>)
    | undefined
  readonly tools?: ((chatId: string) => ToolGatewayConfig) | undefined
  readonly cleanup?: ((chatId: string, cwd: string) => Promise<void>) | undefined
  readonly forget?: ((chatId: string) => void) | undefined
  readonly runtime: AgentRuntimeService
  readonly bindings: ChatBindings
  readonly recover: (chatId: string, promptId: string) => Promise<RunnerChatRecovery | undefined>
  readonly sink: (chatId: string) => RuntimeEventSink
  readonly activity?: ((running: boolean) => void) | undefined
  readonly log: (line: string) => void
}

type Selections = Readonly<Record<string, string>>

export interface ChatCommands {
  readonly deliver: LiveDelivery
  readonly configure: (
    chatId: string,
    configId: string,
    save: () => Promise<Selections>
  ) => Promise<unknown>
  readonly run: (chatId: string, command: RunnerChatCommand) => Promise<void>
  readonly retire: (chatId: string) => Promise<void>
  readonly pauseForUpdate: () => Promise<void>
  readonly settleLostTurns: () => Promise<void>
  readonly idle: () => Promise<void>
}

const bindingFor = (start: RunnerChatRecovery["start"]): ChatBinding => ({
  assignmentId: start.commandId,
  harnessId: start.harnessId,
  cwd: start.cwd,
  ...(start.configSelections === undefined ? {} : { configSelections: start.configSelections })
})

type Prompt = Extract<RunnerChatCommand, { type: "prompt" }>

export const makeChatCommands = ({
  account,
  saved = async () => undefined,
  attachments,
  tools,
  forget,
  cleanup,
  runtime,
  bindings,
  recover,
  sink,
  activity,
  log
}: ChatCommandsOptions): ChatCommands => {
  const live = liveDelivery(
    bindings,
    runtime,
    sink,
    attachments,
    (id) => handoff.paused(id),
    saved,
    log
  )
  const handoff = chatHandoff(bindings, runtime, live.sink, activity)
  const turns = new Set<Promise<void>>()
  const chatTails = new Map<string, Promise<void>>()

  const bound = (chatId: string): ChatBinding => {
    const binding = bindings.get(chatId)
    if (binding === undefined) throw new Error(`This runner hasn't started chat ${chatId}`)
    return binding
  }

  const restoreSettings = async (binding: ChatBinding, id: string) => {
    if (binding.harnessId !== "codex") return
    for (const key of ["model", "effort", "speed"]) {
      const value = binding.configSelections?.[key]
      if (value) await Effect.runPromise(runtime.setConfigOption(id, key, value))
    }
  }

  const loaded = async (
    chatId: string,
    binding = bound(chatId),
    resume = false
  ): Promise<string> => {
    const options =
      binding.configSelections === undefined
        ? undefined
        : { configSelections: binding.configSelections }
    if (binding.agentSessionId === undefined) {
      const agentSessionId = await Effect.runPromise(
        runtime.createAgentSession(
          binding.harnessId,
          binding.cwd,
          handoff.sink(chatId),
          await account?.(binding, chatId),
          binding.harnessId === "codex" ? tools?.(chatId) : undefined,
          options
        )
      )
      await restoreSettings(binding, agentSessionId)
      bindings.set(chatId, { ...binding, agentSessionId })
      return agentSessionId
    }
    if (runtime.loadedAgentSessionIds().includes(binding.agentSessionId))
      return binding.agentSessionId
    const metadata = await Effect.runPromise(
      runtime.loadAgentSession(
        binding.harnessId,
        binding.agentSessionId,
        binding.cwd,
        handoff.sink(chatId),
        await account?.(binding, chatId),
        binding.harnessId === "codex" ? tools?.(chatId) : undefined,
        resume ? { ...options, resumeInterruptedTurn: { stoppedTasks: [], notice: "" } } : options
      )
    )
    await restoreSettings(binding, metadata.sessionId)
    return metadata.sessionId
  }

  const runTurn = (
    chatId: string,
    agentSessionId: string,
    promptId: string,
    text: string,
    files: ReadonlyArray<PromptAttachmentInput>
  ): void => {
    bindings.set(chatId, { ...bound(chatId), promptId })
    const turn = Effect.runPromise(
      runtime.prompt(agentSessionId, { text, ...(files.length ? { attachments: files } : {}) })
    )
      .then(
        () => undefined,
        (cause: unknown) => log(`Chat ${chatId}'s turn failed: ${messageOf(cause)}`)
      )
      .finally(() => {
        const binding = bindings.get(chatId)
        if (binding?.promptId === promptId && !handoff.paused(chatId)) handoff.finish(chatId)
        turns.delete(turn)
      })
    turns.add(turn)
  }

  const openForPrompt = async (chatId: string, prompt: Prompt) => {
    const binding = bindings.get(chatId)
    if (
      binding &&
      (prompt.assignmentId === undefined || prompt.assignmentId === binding.assignmentId)
    ) {
      try {
        return { agentSessionId: await loaded(chatId), text: prompt.text }
      } catch (cause) {
        if (!(cause instanceof AgentRuntimeError && cause.conversationMissing === true)) throw cause
      }
    }
    const recovery = await recover(chatId, prompt.promptId)
    if (!recovery) return undefined
    const { start, recap } = recovery
    if (prompt.assignmentId !== undefined && start.commandId !== prompt.assignmentId)
      return undefined
    const agentSessionId = await loaded(chatId, bindingFor(start))
    log(`Chat ${chatId} opened a new agent session from its Cloud history`)
    const text = recap === "" ? prompt.text : `${recap}\n\n${prompt.text}`
    return { agentSessionId, text }
  }

  const apply = async (chatId: string, command: RunnerChatCommand): Promise<void> => {
    if (command.type === "start") {
      if (bindings.get(chatId) !== undefined) return
      await loaded(chatId, bindingFor(command))
      return
    }
    if (command.type === "prompt") {
      const open = async () => {
        const refs = command.attachments ?? []
        if (refs.length && !attachments) throw new HttpFailure(422, "Attachments unavailable")
        const opened = await openForPrompt(chatId, command)
        if (!opened) return undefined
        const files = refs.length && attachments ? attachments(refs) : []
        return { ...opened, files: await files }
      }
      const opened = await open().catch(async (cause: unknown) => {
        log(`Opening chat ${chatId} failed: ${messageOf(cause)}`)
        await sink(chatId)({
          kind: "session.error",
          subjectId: chatId,
          payload: {
            message:
              cause instanceof HttpFailure
                ? cause.message
                : "Couldn't open the agent session. Check the sandbox and try again."
          }
        })
        return undefined
      })
      if (opened)
        runTurn(chatId, opened.agentSessionId, command.promptId, opened.text, opened.files)
      return
    }
    const agentSessionId = await loaded(chatId)
    switch (command.type) {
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
        forget?.(chatId)
    }
  }

  const recoverTurn = async (chatId: string, binding: ChatBinding) => {
    if (
      await handoff.resume(chatId, async (id) => {
        await loaded(id, bound(id), true)
      })
    )
      return
    log(`Chat ${chatId}'s turn was cut off when the runner stopped`)
    await sink(chatId)({
      kind: "session.updated",
      subjectId: binding.agentSessionId ?? chatId,
      payload: { stopReason: "end_turn", stopKind: "interrupted" }
    })
    handoff.finish(chatId)
  }

  const serialize = <T>(chatId: string, work: () => Promise<T>) => {
    const tail = (chatTails.get(chatId) ?? Promise.resolve()).then(work)
    const settled = tail.then(
      () => undefined,
      () => undefined
    )
    chatTails.set(chatId, settled)
    return tail
  }
  return {
    deliver: (id, submit) => serialize(id, () => live.deliver(id, submit)),
    configure: (chatId, configId, save) =>
      serialize(chatId, async () => {
        const configSelections = await save()
        const binding = bindings.get(chatId)
        if (!binding) return { configId }
        bindings.set(chatId, { ...binding, configSelections })
        const id = binding.agentSessionId
        if (!id || !runtime.loadedAgentSessionIds().includes(id)) return { configId }
        const configOptions = await Effect.runPromise(
          runtime.setConfigOption(id, configId, configSelections[configId]!)
        )
        return { configId, configOptions }
      }),
    run: (chatId, command) => {
      const key = `${chatId}:${command.type}:${runnerChatCommandId(command)}`
      return serialize(chatId, async () => {
        if (bindings.handled(key)) return
        await apply(chatId, command)
        bindings.markHandled(key)
      })
    },
    retire: (chatId) =>
      serialize(chatId, async () => {
        const binding = bindings.get(chatId)
        const id = binding?.agentSessionId
        try {
          if (id && runtime.loadedAgentSessionIds().includes(id)) {
            try {
              if (binding.promptId) await Effect.runPromise(runtime.cancel(id))
            } finally {
              await Effect.runPromise(runtime.closeAgentSession(id))
            }
          }
          if (binding) await cleanup?.(chatId, binding.cwd)
        } finally {
          handoff.finish(chatId)
          forget?.(chatId)
          bindings.remove(chatId)
        }
      }),
    pauseForUpdate: async () => {
      await Promise.all(chatTails.values())
      try {
        await handoff.pause()
      } catch (cause) {
        for (const [id, binding] of bindings.all()) {
          if (binding.resumeForUpdate) await recoverTurn(id, binding)
        }
        throw cause
      }
    },
    settleLostTurns: async () => {
      for (const [chatId, binding] of bindings.all()) {
        if (binding.promptId !== undefined) await recoverTurn(chatId, binding)
      }
    },
    idle: async () => {
      await Promise.all(turns)
    }
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
