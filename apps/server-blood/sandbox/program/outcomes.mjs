const { stringify } = JSON
const OWN_FRAME = /^\s*at .*codevisor-code-executor\.js:\d+:\d+\)?\s*$/

export const resultJson = (value) => {
  try {
    return stringify(shown(value)) ?? stringify(String(value))
  } catch {
    return stringify(String(value))
  }
}

export const spokenError = (error) => {
  if (typeof error === "object" && error !== null) {
    if (typeof error.message === "string" && error.message !== "")
      return withoutFrames(error.message)
    if (typeof error.stack === "string" && error.stack !== "") return withoutFrames(error.stack)
  }
  return withoutFrames(String(error))
}

export const thrownText = (error) => {
  if (typeof error !== "object" || error === null) return withoutFrames(String(error))
  const message = typeof error.message === "string" ? error.message : ""
  const stack = typeof error.stack === "string" ? error.stack : ""
  if (message === "" && stack === "") return withoutFrames(String(error))
  if (stack.includes(message)) return withoutFrames(stack)
  return withoutFrames(`${message}\n${stack}`)
}

const shown = (value) => {
  if (!(value instanceof Error)) return value
  const { name, message, stack } = value
  return { ...Object.fromEntries(Object.entries(value)), name, message, stack }
}

const withoutFrames = (text) =>
  text
    .split("\n")
    .filter((line) => !OWN_FRAME.test(line))
    .join("\n")
    .trimEnd()
