import { ask } from "./asking.mjs"
import { followEvents } from "./events.mjs"

const MADE_BY_CODEX = /\b(thread|turn)-(\w+)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g

export const makeChanges = async (changes, mistakes) => {
  const names = new Map()
  const events = await followEvents()
  const seen = []
  try {
    await events.untilStarted()
    for (const change of changes) {
      const path = filled(names, change.path)
      const answerTo = () => ask(change.method, path, filled(names, change.body))
      const made = await events.during(answerTo, change.hears)
      keepNames(names, change.keep, made.answer.body)
      seen.push(made)
    }
    const refused = await events.during(() => inTurn(mistakes))
    return { names, seen, refusals: refused.answer, afterRefusals: refused.events }
  } finally {
    await events.close()
  }
}

const inTurn = async (mistakes) => {
  const answers = []
  for (const { method, path, body } of mistakes) answers.push(await ask(method, path, body))
  return answers
}

export const named = (names, value) =>
  JSON.parse(
    [...names].reduce(
      (text, [name, given]) =>
        name === "drawn" && !text.includes("<scratch>")
          ? text
          : text.replaceAll(new RegExp(RegExp.escape(given), "gi"), `<${name}>`),
      JSON.stringify(value).replaceAll(MADE_BY_CODEX, "$1-$2")
    )
  )

const filled = (names, value) =>
  value === undefined
    ? undefined
    : JSON.parse(
        JSON.stringify(value).replaceAll(/\$([a-z]\w*)/gi, (_, name) => names.get(name) ?? name)
      )

const keepNames = (names, keep, body) => {
  for (const [name, path] of Object.entries(keep ?? {})) {
    const value = path.split(".").reduce((part, field) => part?.[field], body)
    if (typeof value === "string") names.set(name, value)
  }
}
