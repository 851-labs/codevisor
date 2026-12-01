import type { FakeMessage } from "./fake-mailbox-test-support.js"
import { headerOf } from "./fake-mailbox-test-support.js"

export type Token = string | Array<Token>

export const tokenize = (text: string, literals: ReadonlyArray<string>): Array<Token> => {
  const stack: Array<Array<Token>> = [[]]
  let index = 0
  const top = () => stack.at(-1)!
  while (index < text.length) {
    const char = text[index]!
    if (char === " ") index += 1
    else if (char === "(") {
      const list: Array<Token> = []
      top().push(list)
      stack.push(list)
      index += 1
    } else if (char === ")") {
      stack.pop()
      index += 1
    } else if (char === '"') index = quoted(text, index, top())
    else if (char === "\u0000") index = literal(text, index, literals, top())
    else index = atom(text, index, top())
  }
  return stack[0]!
}

export const quote = (value: string): string =>
  `"${value.replace(/["\\]/g, (char) => `\\${char}`)}"`

export const inSet = (set: string, value: number, max: number): boolean =>
  set.split(",").some((range) => {
    const [first, last = first] = range
      .split(":")
      .map((bound) => (bound === "*" ? max : Number(bound)))
    return value >= Math.min(first!, last!) && value <= Math.max(first!, last!)
  })

export const internalDate = (date: Date): string => {
  const day = String(date.getUTCDate()).padStart(2, "0")
  const month = months[date.getUTCMonth()]
  const time = date.toISOString().slice(11, 19)
  return `"${day}-${month}-${date.getUTCFullYear()} ${time} +0000"`
}

export const matchesRaw = (message: FakeMessage, query: string): boolean =>
  (query.match(/-?\w+:"[^"]*"|-?"[^"]*"|\S+/g) ?? []).every((term) => {
    const negated = term.startsWith("-")
    return matchesTerm(message, negated ? term.slice(1) : term) !== negated
  })

const matchesTerm = (message: FakeMessage, term: string): boolean => {
  const [key, ...rest] = term.split(":")
  const value = rest.join(":").replaceAll('"', "").toLowerCase()
  if (rest.length === 0)
    return message.raw.toLowerCase().includes(term.replaceAll('"', "").toLowerCase())

  const header = (name: string) => (headerOf(message.raw, name) ?? "").toLowerCase().includes(value)
  const checks: Record<string, () => boolean> = {
    from: () => header("From"),
    to: () => header("To") || header("Cc"),
    subject: () => header("Subject"),
    rfc822msgid: () => header("Message-ID"),
    label: () =>
      [...message.labels].some((label) => label.replace("\\", "").toLowerCase() === value),
    in: () =>
      value === "anywhere" || message.labels.has(`\\${value[0]?.toUpperCase()}${value.slice(1)}`),
    is: () => isState(message, value)
  }
  return checks[key!.toLowerCase()]?.() ?? true
}

const isState = (message: FakeMessage, value: string): boolean => {
  if (value === "unread") return !message.flags.has("\\Seen")
  if (value === "read") return message.flags.has("\\Seen")
  if (value === "starred") return message.labels.has("\\Starred")

  return true
}

const quoted = (text: string, start: number, into: Array<Token>): number => {
  let value = ""
  let index = start + 1
  while (text[index] !== '"') {
    if (text[index] === "\\") index += 1
    value += text[index]
    index += 1
  }
  into.push(value)
  return index + 1
}

const literal = (
  text: string,
  start: number,
  literals: ReadonlyArray<string>,
  into: Array<Token>
): number => {
  const end = text.indexOf("\u0000", start + 1)
  into.push(literals[Number(text.slice(start + 1, end))] ?? "")
  return end + 1
}

const atom = (text: string, start: number, into: Array<Token>): number => {
  let index = start
  let depth = 0
  while (index < text.length) {
    const char = text[index]!
    if (char === "[") depth += 1
    if (char === "]") depth -= 1
    if (depth === 0 && (char === " " || char === "(" || char === ")")) break
    index += 1
  }
  into.push(text.slice(start, index))
  return index
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
