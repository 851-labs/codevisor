import { randomUUID } from "node:crypto"

export const maxPromptBytes = 24_000

const maxFiles = 10
const localId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/

export function slashToken(text) {
  if (typeof text !== "string") return false
  const start = text.trimStart()
  return start.startsWith("/") && !/^\/[^/\s]+\//u.test(start)
}

export function plainPrompt(text) {
  return acceptedText(text)
}

function acceptedText(text, skill, bot = false) {
  return (
    typeof text === "string" &&
    text.isWellFormed() &&
    text.trim() !== "" &&
    Buffer.byteLength(text) <= maxPromptBytes &&
    (bot || skill?.invocation === text.trimStart().split(/\s/, 1)[0] || !slashToken(text)) &&
    !/<\/?codevisor-(?:quote|event)/i.test(text) &&
    !/\p{Cc}/u.test(text.replaceAll("\n", "").replaceAll("\t", ""))
  )
}

export function promptInput(request, skill, allowQuotes = false) {
  return validatedInput(request, { skill, allowQuotes })
}

export function botPromptInput(request, allowQuotes = false) {
  return validatedInput(request, { bot: true, allowQuotes })
}

function validatedInput({ text, files = [], attachments, quotes }, { skill, bot, allowQuotes }) {
  if (attachments !== undefined || !Array.isArray(files) || files.length > maxFiles)
    return undefined
  if (skill?.command && (text !== "/compact" || files.length !== 0)) return undefined
  if (
    quotes !== undefined &&
    (!allowQuotes || skill || !Array.isArray(quotes) || !quotes.length || quotes.length > 8)
  )
    return undefined
  const contentOnly = text === "" && (files.length > 0 || quotes !== undefined)
  if (!contentOnly && !acceptedText(text, skill, bot)) return undefined

  const ids = [...files]
  if (!ids.every((id) => typeof id === "string" && localId.test(id))) return undefined
  if (new Set(ids).size !== ids.length) return undefined
  const input = { text, files: Object.freeze(ids) }
  if (quotes) input.quotes = structuredClone(quotes)
  return Object.freeze(input)
}

export function requireFiles(files, ids) {
  if (!ids.length) return
  if (typeof files?.upload !== "function" || files.valid(ids) !== true)
    throw new Error("Attachments unavailable")
}

export function promptBody({ input, ticket, bot }, attachments, quoted) {
  const body = {
    text: quoted?.wire ?? input.text,
    messageId: ticket,
    clientActionId: bot ? ticket : randomUUID()
  }
  if (!bot) body.delivery = input.delivery || "queue"
  if (attachments) body.attachments = attachments
  return Object.freeze(body)
}
