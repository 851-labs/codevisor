import {
  AgentRuntimeError,
  adapterPromise,
  normalizePromptInput,
  runtimeError,
  withAttachmentNotes,
  type AgentSessionHandle,
  type PromptInput,
  type PromptResult,
  type RuntimeEmit
} from "@codevisor/agent-runtime"
import type { ManagedSession, Turn, TurnResult } from "@lil-tech/harness-kit"
import { Effect } from "effect"

import { ended, runtimeEvent, started } from "./events.js"

interface Running {
  readonly kind: "running"
  readonly turn: Turn
  readonly finished: Promise<PromptResult>
}

type State = { kind: "idle" } | Running | { kind: "closing"; closed: Promise<void> }

const makeHandle = (
  chat: ManagedSession<"codex">,
  emit: RuntimeEmit,
  release: () => Promise<void>
): AgentSessionHandle => {
  let state: State = { kind: "idle" }

  const ask = async (input: string | PromptInput, signal: AbortSignal) => {
    if (state.kind !== "idle") throw unavailable(state)
    const turn = chat.prompt(promptText(input), { signal })
    const finished = deliver(chat, turn, emit)
    state = { kind: "running", turn, finished }
    try {
      return await finished
    } finally {
      if (state.kind === "running") state = { kind: "idle" }
    }
  }

  const close = () => {
    if (state.kind === "closing") return state.closed
    const closed = finish(state).finally(() => chat.close().finally(release))
    state = { kind: "closing", closed }
    return closed
  }

  return {
    prompt: (input) =>
      Effect.tryPromise({
        try: (signal) => ask(input, signal),
        catch: (cause) => runtimeError("prompt", cause)
      }),
    cancel: adapterPromise("cancel", async () => {
      await finish(state)
      return { runtimeState: "reusable" as const }
    }),
    steer: (input) =>
      adapterPromise("steer", async () => {
        if (state.kind !== "running") return false
        return (await state.turn.steer?.(promptText(input))) === "accepted"
      }),
    close: adapterPromise("close", close),
    setMode: () => unsupported("setMode"),
    setConfigOption: () => unsupported("setConfigOption")
  }
}

const promptText = (input: string | PromptInput): string => {
  const { text, attachments } = normalizePromptInput(input)
  return withAttachmentNotes(text, attachments ?? [])
}

const finish = async (state: State) => {
  if (state.kind !== "running") return
  await state.turn.cancel()
  await state.finished
}

const deliver = async (
  chat: ManagedSession<"codex">,
  turn: Turn,
  emit: RuntimeEmit
): Promise<PromptResult> => {
  await emit(started(chat.id, turn.id))
  const result = await drain(chat.id, turn, emit)
  await emit(ended(chat.id, turn.id, result))
  return { stopReason: result.status === "cancelled" ? "cancelled" : "end_turn" }
}

const drain = async (id: string, turn: Turn, emit: RuntimeEmit): Promise<TurnResult> => {
  try {
    for await (const event of turn.events) await emit(runtimeEvent(id, event))
    return await turn.result
  } catch (cause) {
    await turn.cancel().catch(() => undefined)
    await turn.result
    const message = runtimeError("readTurn", cause).message
    return { status: "failed", error: { code: "transport", message } }
  }
}

const unavailable = (state: Exclude<State, { kind: "idle" }>) =>
  new AgentRuntimeError({
    operation: "prompt",
    message: state.kind === "running" ? "A turn is already in progress." : "The chat is closed."
  })

const unsupported = (operation: string) =>
  Effect.fail(
    new AgentRuntimeError({
      operation,
      message: "Codex (Harness Kit) uses the local CLI configuration in read-only mode."
    })
  )

export { makeHandle }
