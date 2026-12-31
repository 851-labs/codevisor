import { resultJson, spokenError, thrownText } from "./outcomes.mjs"

const { parse, stringify } = JSON

globalThis.desk = (post) => {
  const send = (message) => post(stringify(message))
  let waiting = new Map()
  let nextCall = 1
  let outcome
  let isOver = false

  const finish = () => {
    if (isOver) return
    isOver = true
    const output = stringify(outputsLeft())
    const members = [...outcome, ...(output === undefined ? [] : [`"output":${output}`])]
    post(`{"method":"done","params":{${members.join(",")}}}`)
  }

  const giveGlobals = (context) => {
    globalThis.__codevisor_log = (level, line) => {
      send({ method: "log", params: { line: `[${level}] ${line}` } })
    }
    globalThis.__codevisor_status = (text) => {
      if (text !== undefined) send({ method: "status", params: { text: String(text) } })
    }
    globalThis.__codevisor_invokeTool = (path, args, target) =>
      new Promise((resolve, reject) => {
        const id = nextCall++
        send({ id, method: "call", params: { path: String(path), args, target } })
        waiting.set(id, { resolve, reject })
      })
    globalThis.__codevisor_context = stringify(context ?? {})
  }

  const settle = (id, act) => {
    const call = waiting.get(id)
    waiting.delete(id)
    if (call !== undefined) act(call)
  }

  const handlers = {
    begin: ({ context }) => {
      waiting = new Map()
      outcome = undefined
      isOver = false
      giveGlobals(context)
    },
    started: (_, promise) => {
      promise.then(
        (value) => (outcome = value === undefined ? [] : [`"value":${resultJson(value)}`]),
        (error) => (outcome = [`"error":${stringify(thrownText(error))}`])
      )
    },
    failed: (_, error) => {
      outcome = [`"error":${stringify(spokenError(error))}`]
      finish()
    },
    answer: ({ id, json }) => settle(id, ({ resolve }) => resolve(json)),
    refusal: ({ id, message, code, details }) => {
      settle(id, ({ reject }) => reject(toolError(message, code, details)))
    },
    rest: () => {
      if (waiting.size > 0) return
      outcome ??= [`"isUnsettled":true`]
      finish()
    }
  }

  return (text, value) => {
    const message = parse(text)
    handlers[message.kind](message, value)
  }
}

const outputsLeft = () => {
  const outputs = globalThis.__codevisor_outputs
  return Array.isArray(outputs) && outputs.length > 0 ? outputs : undefined
}

const toolError = (message, code, details) => {
  const error = new Error(message)
  if (code !== undefined) error.code = code
  if (details !== undefined) error.detailsJson = details
  return error
}
