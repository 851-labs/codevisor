let index = 0

export const says = (text, more = {}) => ({
  step: { step_index: 1, step_type: "agent_response", state: "ACTIVE", text_delta: text, ...more }
})
export const tool = (step_index, state, name, parameters = {}, more = {}) => ({
  step: { step_index, step_type: "tool", state, tool_info: { name, parameters, ...more } }
})
export const call = (name, parameters, more, state = "DONE") => {
  index += 1
  return [
    tool(index + 100, "ACTIVE", name, parameters),
    tool(index + 100, state, name, parameters, more)
  ]
}
export const ends = (more = {}) => ({ result: { status: "SUCCESS", ...more } })
export const fails = (error) => ({ result: { status: "ERROR", error } })
export const turn = (...moves) => [...moves, ends()]
export const base = { turns: { "": turn(says("Hello")) } }
