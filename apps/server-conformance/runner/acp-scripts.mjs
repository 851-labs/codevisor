export const say = (text, more = {}) => ({
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...more }
})

export const think = (text) => ({
  update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text } }
})

export const tool = (toolCallId, more = {}) => ({
  update: { sessionUpdate: "tool_call", toolCallId, title: "Run it", ...more }
})

export const toolUpdate = (toolCallId, more = {}) => ({
  update: { sessionUpdate: "tool_call_update", toolCallId, ...more }
})

export const modes = {
  currentModeId: "default",
  availableModes: [
    { id: "default", name: "Default" },
    { id: "plan", name: "Plan Mode", description: "Think first" },
    { id: "yolo", name: "Bypass permissions" },
    { id: "read-only", name: "Look" },
    { id: "other", name: "Something else" }
  ]
}

export const configOptions = [
  {
    type: "select",
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "a",
    options: [
      { value: "a", name: "A" },
      { value: "b", name: "B", description: "Bigger" }
    ]
  },
  {
    type: "select",
    id: "thinking",
    name: "Thinking: level",
    category: "thought_level",
    currentValue: "low",
    options: [
      {
        group: "usual",
        name: "Usual",
        options: [
          { value: "low", name: "Low effort" },
          { value: "high", name: "Reasoning: High" }
        ]
      }
    ]
  },
  { type: "boolean", id: "verbose", name: "Verbose", currentValue: true }
]

export const permissionOptions = [
  { optionId: "yes", name: "Allow", kind: "allow_once" },
  { optionId: "always", name: "Always", kind: "allow_always" },
  { optionId: "no", name: "Reject", kind: "reject_once" }
]

export const permission = (toolCall, more = {}) => ({
  ask: "session/request_permission",
  params: {
    sessionId: "session-1",
    toolCall: { toolCallId: "call-1", ...toolCall },
    options: permissionOptions,
    ...more
  }
})

export const isQuestionDone = ({ payload }) => payload?.sessionUpdate === "question_resolved"
export const hasText = (text) => (event) => event.payload?.content?.text === text
export const slowly = (moves) => moves.flatMap((move) => [{ wait: 40 }, move])
export const until = (name) => ({ until: name })
export const cancelled = [until("session/cancel"), { stop: "cancelled" }]
