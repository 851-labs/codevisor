import { createHash } from "node:crypto"

import { nextPages, pathOf, questionsFrom, whyNotAsked } from "./questions.mjs"
import { address } from "./servers.mjs"

const PATIENCE_MS = 60_000
const PAGES = 4
const TOGETHER = 6

export const readingQuestions = (routes, ids) => {
  const questions = questionsFrom(ids)
  return routes
    .filter((route) => whyNotAsked(route) === undefined)
    .flatMap((route) => (questions[route] ?? [{}]).map((values) => ({ route, values })))
}

export const askAll = async (questions, keep, { follows }) => {
  const waiting = questions.map((question) => ({ ...question, page: 1 })).toReversed()
  const askNext = async () => {
    for (let question = waiting.pop(); question !== undefined; question = waiting.pop()) {
      const answer = await ask("GET", pathOf(question.route, question.values))
      keep(question, answer)
      const next = follows ? pageAfter(question, answer) : undefined
      if (next !== undefined) waiting.push(next)
    }
  }
  await Promise.all(Array.from({ length: TOGETHER }, askNext))
}

const pageAfter = ({ route, values, page }, { body }) => {
  const [field, parameter] = nextPages[route] ?? []
  const cursor = body?.[field]
  if (cursor === undefined || cursor === null || page >= PAGES) return undefined
  return { route, values: { ...values, [parameter]: cursor }, page: page + 1 }
}

export const ask = async (method, path, body) => {
  const answer = await askOnce(method, path, body)
  return method === "GET" && /ECONNRESET/.test(answer.status) ? askOnce(method, path) : answer
}

const askOnce = async (method, path, body) => {
  const response = await fetch(`${address}${path}`, {
    method,
    signal: AbortSignal.timeout(PATIENCE_MS),
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  }).catch((cause) => ({ problem: String(cause.cause ?? cause) }))
  if (response.problem !== undefined) return { status: response.problem }

  const type = (response.headers.get("content-type") ?? "").replace(/; charset=utf-8$/i, "")
  const bytes = Buffer.from(await response.arrayBuffer())
  return { status: response.status, type, body: readable(type, bytes) }
}

const readable = (type, bytes) => {
  if (type === "application/json") return JSON.parse(bytes.toString("utf8"))
  return `${bytes.length} bytes, ${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`
}
