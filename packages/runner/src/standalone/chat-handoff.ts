import type { AgentRuntimeService, RuntimeEvent, RuntimeEventSink } from "@codevisor/agent-runtime"
import { Effect } from "effect"

import type { ChatBindings } from "./chat-bindings.js"

type Resume = (chatId: string) => Promise<void>

export const chatHandoff = (
  bindings: ChatBindings,
  runtime: AgentRuntimeService,
  send: (chatId: string) => RuntimeEventSink
) => {
  const active = new Set<string>()
  const pausing = new Map<string, { end?: RuntimeEvent }>()
  const resuming = new Set<string>()

  const finish = (chatId: string) => {
    const binding = bindings.get(chatId)
    if (!binding?.promptId) return
    const { promptId: _done, resumeForUpdate: _resume, ...rest } = binding
    bindings.set(chatId, rest)
  }

  const sink = (chatId: string): RuntimeEventSink => {
    const deliver = send(chatId)
    return (event) => {
      if (event.kind !== "session.updated") return deliver(event)
      const payload = Object(event.payload)
      if (payload.turnState === "started") {
        active.add(chatId)
        if (resuming.delete(chatId)) return
      }
      if (payload.turnState === "ended") {
        active.delete(chatId)
        resuming.delete(chatId)
        const pause = pausing.get(chatId)
        if (pause && payload.stopReason === "cancelled") {
          pause.end = event
          return
        }
        finish(chatId)
      }
      return deliver(event)
    }
  }

  const pauseOne = async (chatId: string, sessionId: string) => {
    if (!runtime.pauseForRestart || !active.has(chatId)) throw new Error("Chat is busy")
    const pause: { end?: RuntimeEvent } = {}
    pausing.set(chatId, pause)
    try {
      const result = await Effect.runPromise(runtime.pauseForRestart(sessionId))
      const current = bindings.get(chatId)
      if (!current?.promptId) return
      if (!result.resumesInterruptedTurn) throw new Error("Chat cannot resume")
      bindings.set(chatId, { ...current, resumeForUpdate: true })
    } catch (error) {
      if (pause.end) {
        finish(chatId)
        await send(chatId)(pause.end)
      }
      throw error
    } finally {
      pausing.delete(chatId)
    }
  }

  return {
    sink,
    finish,
    paused: (chatId: string) =>
      pausing.has(chatId) || bindings.get(chatId)?.resumeForUpdate === true,
    pause: async () => {
      const live = bindings.all().filter(([, binding]) => binding.promptId !== undefined)
      if (
        live.some(
          ([id, binding]) =>
            !active.has(id) || binding.harnessId !== "codex" || !binding.agentSessionId
        )
      )
        throw new Error("Chat is still starting or cannot resume")
      for (const [id, binding] of live) {
        if (bindings.get(id)?.promptId) await pauseOne(id, binding.agentSessionId!)
      }
    },
    resume: async (chatId: string, load: Resume) => {
      const current = bindings.get(chatId)
      if (!current?.resumeForUpdate || !current.agentSessionId) return false
      const { resumeForUpdate: _resume, ...binding } = current
      bindings.set(chatId, binding)
      resuming.add(chatId)
      try {
        await load(chatId)
        return true
      } catch {
        resuming.delete(chatId)
        return false
      }
    }
  }
}
