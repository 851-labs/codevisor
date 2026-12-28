import { RunnerChatStartCommand, SessionSummary } from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect, Schema } from "effect"

import type { ChatBinding } from "./chat-bindings.js"
import type { ChatCommandsOptions } from "./chat-commands.js"
import { bindingFor, restoreSettings } from "./chat-control-state.js"

export type RunnerFork = (chatId: string) => Promise<SessionSummary>

interface ForkHost extends Pick<
  ChatCommandsOptions,
  "runtime" | "bindings" | "account" | "tools" | "forget" | "sink" | "log" | "sessionRequest"
> {
  readonly serialize: <T>(chatId: string, work: () => Promise<T>) => Promise<T>
}

export const runnerFork =
  (host: ForkHost): RunnerFork =>
  (id) =>
    host.serialize(id, async () => {
      if (!host.sessionRequest) throw new HttpFailure(404, "Forking isn't available on this runner")
      const source = host.bindings.get(id)
      if (source?.promptId)
        throw new HttpFailure(409, "Wait for the agent to finish before forking this chat")

      const fork = readFork(id, await host.sessionRequest(id, "fork", "", {}))

      const thread = sourceThread(source, fork)
      if (thread) await host.serialize(fork.session.id, () => bindFork(host, fork, thread))
      return fork.session
    })

const Fork = Schema.Struct({
  session: SessionSummary,
  sourceAssignmentId: Schema.NonEmptyString,
  start: RunnerChatStartCommand
})
type Fork = typeof Fork.Type
const decodeFork = Schema.decodeUnknownOption(Fork)

const readFork = (id: string, value: unknown) => {
  const decoded = decodeFork(value)
  if (decoded._tag === "None" || !validFork(id, decoded.value))
    throw new HttpFailure(502, "Invalid fork returned by Cloud")
  return decoded.value
}

const validFork = (id: string, { session, start, sourceAssignmentId }: Fork) =>
  session.id !== "" &&
  session.id !== id &&
  session.createdBy === "user" &&
  !session.createdByAgentId &&
  session.forkedFromAgentId === id &&
  session.forkedFromAgentMachineId === session.serverId &&
  session.harnessId === "codex" &&
  start.harnessId === session.harnessId &&
  start.cwd === session.cwd &&
  start.commandId !== "" &&
  start.commandId !== sourceAssignmentId

const sourceThread = (source: ChatBinding | undefined, fork: Fork) => {
  if (!source) return undefined
  const assigned =
    source.assignmentId === fork.sourceAssignmentId &&
    source.harnessId === fork.start.harnessId &&
    source.cwd === fork.start.cwd &&
    !source.needsRecap
  if (!assigned) return undefined
  return source.agentSessionId
}

const bindFork = async (host: ForkHost, { session, start }: Fork, thread: string) => {
  const { id } = session
  if (host.bindings.get(id)) return

  const binding = bindingFor(start)
  try {
    const agentSessionId = await forkThread(host, id, binding, thread)
    if (!agentSessionId || agentSessionId === thread)
      throw new Error("Codex didn't fork the thread")
    await saveThread(host, id, binding, agentSessionId)
  } catch (cause) {
    host.forget?.(id)
    host.log(
      `Chat ${id} will recover from Cloud history after a failed Codex fork: ${String(cause)}`
    )
  }
}

const forkThread = async (host: ForkHost, id: string, binding: ChatBinding, forkFrom: string) => {
  const account = await host.account?.(binding, id)
  return Effect.runPromise(
    host.runtime.createAgentSession(
      binding.harnessId,
      binding.cwd,
      host.sink(id),
      account,
      host.tools?.(id),
      { forkFrom, ...(binding.configSelections && { configSelections: binding.configSelections }) }
    )
  )
}

const saveThread = async (
  host: ForkHost,
  id: string,
  binding: ChatBinding,
  agentSessionId: string
) => {
  try {
    await restoreSettings(host.runtime, binding, agentSessionId, false)
    host.bindings.set(id, { ...binding, agentSessionId })
  } catch (cause) {
    await Effect.runPromise(host.runtime.closeAgentSession(agentSessionId)).catch(() => undefined)
    host.bindings.remove(id)
    throw cause
  }
}
