import {
  clampFailureDetail,
  harnessFailureStop,
  redactSecrets,
  turnUsageObserved,
  type RuntimeEvent
} from "@codevisor/agent-runtime"
import type { HarnessEvent, TurnResult } from "@lil-tech/harness-kit"

const toolStatuses = {
  success: "completed",
  error: "failed",
  cancelled: "cancelled"
}

const runtimeEvent = (subjectId: string, event: HarnessEvent): RuntimeEvent => {
  if (event.type === "usage") {
    const { inputTokens, outputTokens } = event
    return turnUsageObserved(subjectId, {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens
    })
  }

  return { kind: "session.output", subjectId, payload: output(event) }
}

const started = (subjectId: string, turnId: string): RuntimeEvent => ({
  kind: "session.updated",
  subjectId,
  payload: { initiatedBy: "user", turnId, turnState: "started" }
})

const ended = (subjectId: string, turnId: string, result: TurnResult): RuntimeEvent => {
  const stopReason = result.status === "cancelled" ? "cancelled" : "end_turn"
  const payload = { initiatedBy: "user", turnId, turnState: "ended", stopReason }
  if (result.status !== "failed") return { kind: "session.updated", subjectId, payload }

  const message =
    clampFailureDetail(redactSecrets(result.error.message)) ?? "Codex stopped unexpectedly."
  const stop = harnessFailureStop({ message, code: result.error.code })
  return { kind: "session.updated", subjectId, payload: { ...payload, ...stop } }
}

const output = (event: Exclude<HarnessEvent, { type: "usage" }>) => {
  switch (event.type) {
    case "text.delta":
    case "reasoning.delta":
      return {
        sessionUpdate: event.type === "text.delta" ? "agent_message_chunk" : "agent_thought_chunk",
        content: { type: "text", text: event.text }
      }
    case "tool.started": {
      const command = event.name === "commandExecution" && typeof event.input === "string"
      return {
        sessionUpdate: "tool_call",
        toolCallId: event.id,
        title: command ? event.input : event.name,
        kind: command ? "execute" : "other",
        status: "in_progress",
        rawInput: command ? { command: event.input } : event.input
      }
    }
    case "tool.finished":
      return {
        sessionUpdate: "tool_call_update",
        toolCallId: event.id,
        status: toolStatuses[event.outcome],
        rawOutput: event.output
      }
    default:
      return {
        sessionUpdate: "tool_call_update",
        toolCallId: event.id,
        kind: "edit",
        content: [
          { type: "diff", path: event.path, oldText: event.oldText, newText: event.newText }
        ]
      }
  }
}

export { ended, runtimeEvent, started }
