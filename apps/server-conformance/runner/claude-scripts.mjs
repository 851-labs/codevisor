export const init = (more = {}) => ({
  say: {
    type: "system",
    subtype: "init",
    model: "claude-opus-5",
    slash_commands: ["compact", "review"],
    skills: ["review"],
    fast_mode_state: "off",
    ...more
  }
})

export const system = (subtype, more = {}) => ({ say: { type: "system", subtype, ...more } })

export const state = (name) => system("session_state_changed", { state: name })

export const idle = [{ wait: 60 }, state("idle")]

export const stream = (event, parent = null) => ({
  say: { type: "stream_event", parent_tool_use_id: parent, event }
})

export const began = (id = "msg_1", parent = null) =>
  stream({ type: "message_start", message: { id, role: "assistant" } }, parent)

export const text = (words, parent = null) =>
  stream(
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: words } },
    parent
  )

export const thought = (words, parent = null) =>
  stream(
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: words } },
    parent
  )

export const stopped = (reason = "end_turn", parent = null) =>
  stream({ type: "message_delta", delta: { stop_reason: reason } }, parent)

export const assistant = (content, more = {}, outer = {}) => ({
  say: {
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      id: "msg_1",
      role: "assistant",
      model: "claude-opus-5",
      content,
      stop_reason: "end_turn",
      usage: {
        input_tokens: 10,
        cache_creation_input_tokens: 5,
        cache_read_input_tokens: 100,
        output_tokens: 3
      },
      ...more
    },
    ...outer
  }
})

export const prose = (words) => ({ type: "text", text: words })

export const toolUse = (id, name, input) => ({ type: "tool_use", id, name, input })

export const toolResult = (id, content, more = {}, outer = {}) => ({
  say: {
    type: "user",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, ...more }]
    },
    ...outer
  }
})

const failed = { is_error: true, stop_reason: null, result: undefined, errors: [] }

export const result = (more = {}) => ({
  say: {
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 1,
    stop_reason: "end_turn",
    result: "Hello",
    total_cost_usd: 0.25,
    usage: {
      input_tokens: 10,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 100,
      output_tokens: 3
    },
    modelUsage: { "claude-opus-5": { contextWindow: 200000 } },
    ...(more.subtype === undefined ? {} : failed),
    ...more
  }
})

export const reply = (words = "Hello", id = "msg_1") => [
  state("running"),
  began(id),
  text(words),
  stopped(),
  assistant([prose(words)], { id }),
  result(),
  ...idle
]

export const replying = { "": [init(), ...reply()] }
