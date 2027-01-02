import {
  AgentRuntimeError,
  isModeUnavailable,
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
import {
  assignedChat,
  observeControls,
  restoreSettings,
  startChoices
} from "./chat-control-state.js"
import { applyChatMode, chatControls, type ChatControls } from "./chat-controls.js"
import { chatHandoff, resumeLookup } from "./chat-handoff.js"
import { liveDelivery, type LiveDelivery } from "./live-delivery.js"
import { recordTurnStart } from "./managed-work.js"
import { runnerFork, type RunnerFork } from "./runner-fork.js"
import type { sessionRequest } from "./session-routes.js"

export interface ChatCommandsOptions {
  readonly sessionRequest?: ReturnType<typeof sessionRequest> | undefined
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
  readonly withNote?: (chatId: string, text: string) => string
  readonly activity?: ((running: boolean) => void) | undefined
  readonly log: (line: string) => void
}

type Selections = Readonly<Record<string, string>>

export interface ChatCommands {
  readonly fork: RunnerFork
  readonly controls: ChatControls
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

interface LoadOptions {
  readonly resume?: boolean
  readonly clearingGoal?: boolean
}

type Prompt = Extract<RunnerChatCommand, { type: "prompt" }>

export const makeChatCommands = ({
  account,
  sessionRequest,
  saved = async () => undefined,
  attachments,
  tools,
  forget,
  cleanup,
  runtime,
  bindings,
  recover,
  sink,
  withNote = (_chatId, text) => text,
  activity,
  log
}: ChatCommandsOptions): ChatCommands => {
  const assigned = assignedChat(bindings, sessionRequest)
  const live = liveDelivery(
    bindings,
    runtime,
    (id) => observeControls(bindings, id, sink(id)),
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

  const connect = async (chatId: string, binding: ChatBinding, resume: boolean) => {
    const options = startChoices(binding)
    const context = await resumeLookup(resume, async () => account?.(binding, chatId))
    const gateway = tools?.(chatId)
    const emit = handoff.sink(chatId)
    if (binding.agentSessionId === undefined) {
      return Effect.runPromise(
        runtime.createAgentSession(binding.harnessId, binding.cwd, emit, context, gateway, options)
      )
    }

    const metadata = await Effect.runPromise(
      runtime.loadAgentSession(
        binding.harnessId,
        binding.agentSessionId,
        binding.cwd,
        emit,
        context,
        gateway,
        resume ? { ...options, resumeInterruptedTurn: { stoppedTasks: [], notice: "" } } : options
      )
    )
    return metadata.sessionId
  }

  const loaded = async (
    chatId: string,
    selected?: ChatBinding,
    options: LoadOptions = {}
  ): Promise<string> => {
    const current = selected ?? bound(chatId)
    const id = current.agentSessionId
    if (id && runtime.loadedAgentSessionIds().includes(id)) return id

    const binding = selected ?? (await resumeLookup(options.resume, () => assigned(chatId)))
    if (current.assignmentId && current.assignmentId !== binding.assignmentId)
      throw new HttpFailure(409, "This chat moved to a different runner")

    const agentSessionId = await connect(chatId, binding, options.resume === true)
    const latest = bindings.get(chatId)
    if (options.resume && latest?.promptId !== binding.promptId) return agentSessionId
    const opened = { ...binding, agentSessionId }
    try {
      bindings.set(chatId, opened)
      await restoreSettings(runtime, binding, agentSessionId, options.clearingGoal === true)
      return agentSessionId
    } catch (cause) {
      await Effect.runPromise(runtime.closeAgentSession(agentSessionId)).catch(() => undefined)
      if (bindings.get(chatId) !== opened) bindings.set(chatId, opened)
      throw cause
    }
  }

  const openOrReplace = async (id: string, binding: ChatBinding, clearingGoal = false) => {
    try {
      return await loaded(id, binding, { clearingGoal })
    } catch (cause) {
      if (!conversationMissing(cause)) throw cause
      return loaded(id, replacement(binding), { clearingGoal })
    }
  }

  const runTurn = (
    chatId: string,
    agentSessionId: string,
    promptId: string,
    text: string,
    files: ReadonlyArray<PromptAttachmentInput>
  ): void => {
    const { needsRecap: _included, ...current } = bound(chatId)
    bindings.set(chatId, { ...current, promptId })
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
    const matches =
      prompt.assignmentId === undefined || prompt.assignmentId === binding?.assignmentId
    if (binding && matches && !binding.needsRecap) {
      try {
        return { agentSessionId: await loaded(chatId), text: prompt.text }
      } catch (cause) {
        if (!conversationMissing(cause)) throw cause
      }
    }
    const recovery = await recover(chatId, prompt.promptId)
    if (!recovery) return undefined
    const { start, recap } = recovery
    if (prompt.assignmentId !== undefined && start.commandId !== prompt.assignmentId)
      return undefined
    const current = await assigned(chatId, start)
    let agentSessionId
    if (current.needsRecap) agentSessionId = await openOrReplace(chatId, current)
    else agentSessionId = await loaded(chatId, replacement(current))
    log(`Chat ${chatId} opened a new agent session from its Cloud history`)
    const text = recap === "" ? prompt.text : `${recap}\n\n${prompt.text}`
    return { agentSessionId, text }
  }

  const apply = async (chatId: string, command: RunnerChatCommand): Promise<void> => {
    if (command.type === "start") {
      if (bindings.get(chatId) !== undefined) return
      await loaded(chatId, await assigned(chatId, command))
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
            message: openingFailure(cause)
          }
        })
        return undefined
      })
      if (opened) {
        if (sessionRequest) await recordTurnStart(bound(chatId).cwd)
        const text = withNote(chatId, opened.text)
        runTurn(chatId, opened.agentSessionId, command.promptId, text, opened.files)
      }
      return
    }
    if (command.type === "setMode") {
      await applyChatMode(controlHost, chatId, command)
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
      case "close":
        await Effect.runPromise(runtime.closeAgentSession(agentSessionId))
        forget?.(chatId)
    }
  }

  const recoverTurn = async (chatId: string, binding: ChatBinding) => {
    if (
      await handoff.resume(chatId, async (id) => {
        await loaded(id, undefined, { resume: true })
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

  const controlHost = {
    account,
    assigned,
    bindings,
    open: openOrReplace,
    runtime,
    saved,
    serialize,
    sessionRequest
  }
  return {
    fork: runnerFork({
      runtime,
      bindings,
      account,
      tools,
      forget,
      sink: handoff.sink,
      log,
      sessionRequest,
      serialize
    }),
    controls: chatControls(controlHost),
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
      const restoring: Promise<void>[] = []
      for (const [chatId, binding] of bindings.all()) {
        if (binding.promptId === undefined) continue
        restoring.push(
          serialize(chatId, async () => {
            const current = bindings.get(chatId)
            if (
              current?.promptId === binding.promptId &&
              current?.resumeForUpdate === binding.resumeForUpdate
            )
              await recoverTurn(chatId, binding)
          })
        )
      }
      await Promise.all(restoring)
    },
    idle: async () => {
      await Promise.all(turns)
    }
  }
}

const openingFailure = (cause: unknown): string => {
  if (cause instanceof HttpFailure) return cause.message
  if (isModeUnavailable(cause))
    return `${cause.message} Nothing was sent. Choose a mode for this chat, then send your message again.`
  return "Couldn't open the agent session. Check the sandbox and try again."
}

const conversationMissing = (cause: unknown) =>
  cause instanceof AgentRuntimeError && cause.conversationMissing === true

const replacement = (binding: ChatBinding): ChatBinding => {
  const { agentSessionId: _missing, promptId: _lost, resumeForUpdate: _resume, ...rest } = binding
  return { ...rest, needsRecap: true }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
