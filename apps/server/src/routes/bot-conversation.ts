import { isAbsolute } from "node:path"

import type { AttachmentRef, BotConversationPage, EventEnvelope } from "@codevisor/api"
import { SendBotMessageRequest } from "@codevisor/api"

import {
  failureMessage,
  HttpFailure,
  matchRoute,
  readSchema,
  run,
  swallowError,
  writeJson,
  type CodevisorServerServices,
  type EventFanout,
  type RouteState
} from "../server-context.js"
import { isRecord } from "../unknown-values.js"
import { captureMarkdownFiles } from "./assistant-artifacts.js"
import { captureAssistantFile } from "./assistant-files.js"
import { listedBotMessages } from "./bot-message-list.js"
import { listedThreadOfBot, sendThreadMessage } from "./bot-threads.js"
import { botForChat, postBotMessage } from "./bot-turns.js"
import { hasLiveTurn } from "./prompt-queue.js"
import type { RouteContext } from "./route-context.js"

const PAGE_LIMIT = 50
const MAX_PAGE_LIMIT = 200

const requireBotSession = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<void> => {
  if ((await botForChat(services, sessionId)) === undefined) {
    throw new HttpFailure(403, "Only a bot's own chat has messages with the user")
  }
}

const pageLimit = (raw: string | null): number => {
  const parsed = raw === null ? PAGE_LIMIT : Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, MAX_PAGE_LIMIT) : PAGE_LIMIT
}

const pageBefore = (raw: string | null): number | undefined => {
  if (raw === null) return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

export const routeBotConversation = async (route: RouteContext): Promise<boolean> => {
  const { services, fanout, routeState, request, response, url } = route
  const conversationSessionId = matchRoute(url.pathname, "/v1/sessions/:id/conversation")
  if (conversationSessionId !== undefined && request.method === "GET") {
    const page = await botConversationPage(services, routeState, conversationSessionId, {
      before: pageBefore(url.searchParams.get("before")),
      limit: pageLimit(url.searchParams.get("limit"))
    })
    writeJson(response, 200, page)
    return true
  }

  const messagesSessionId = matchRoute(url.pathname, "/v1/sessions/:id/messages")
  const threadId = url.searchParams.get("threadId")
  if (messagesSessionId !== undefined && request.method === "GET" && threadId !== null) {
    writeJson(response, 200, await listedThreadOfBot(route, messagesSessionId, threadId))
    return true
  }

  if (messagesSessionId !== undefined && request.method === "GET") {
    await requireBotSession(services, messagesSessionId)
    writeJson(response, 200, await listedBotMessages(services, messagesSessionId, url.searchParams))
    return true
  }

  if (messagesSessionId !== undefined && request.method === "POST") {
    await requireBotSession(services, messagesSessionId)
    const payload = await readSchema(request, SendBotMessageRequest)
    const text = payload.text.trim()
    const inputs = payload.attachments ?? []
    if (payload.threadId !== undefined) {
      if (inputs.length > 0) {
        throw new HttpFailure(422, "A message in a thread can't carry attachments yet")
      }
      const sent = await sendThreadMessage(route, messagesSessionId, payload.threadId, text)
      writeJson(response, 200, { sent: true, messageId: sent.id })
      return true
    }
    if (text.length === 0 && inputs.length === 0) {
      throw new HttpFailure(422, "A message needs text or an attachment")
    }
    const attachments: Array<AttachmentRef> = []
    for (const input of inputs) {
      if (!isAbsolute(input.path)) {
        throw new HttpFailure(422, `Attachment paths must be absolute: ${input.path}`)
      }
      try {
        const file = await captureAssistantFile(services, { path: input.path }, attachments)
        if (attachments.some((candidate) => candidate.fileId === file.fileId)) continue
        attachments.push(input.name === undefined ? file : { ...file, name: input.name })
      } catch (cause) {
        throw new HttpFailure(422, `Could not attach ${input.path}: ${failureMessage(cause)}`)
      }
    }
    const { cwd } = await run(services.db.getSessionSummary(messagesSessionId))
    const captured = await captureMarkdownFiles(services, text, cwd, attachments)
    const message = await postBotMessage(services, fanout, messagesSessionId, {
      sender: "bot",
      text: captured.markdown,
      ...(captured.attachments.length === 0 ? {} : { attachments: captured.attachments })
    })
    writeJson(response, 200, { sent: true, messageId: message.id })
    return true
  }

  return false
}

export const newestBotConversationPage = async (
  services: CodevisorServerServices,
  routeState: RouteState,
  sessionId: string
): Promise<BotConversationPage | undefined> => {
  if ((await botForChat(services, sessionId)) === undefined) return undefined

  return botConversationPage(services, routeState, sessionId, {
    before: undefined,
    limit: PAGE_LIMIT
  })
}

export const makeBotConversationListener = (
  services: CodevisorServerServices,
  fanout: EventFanout
) => {
  const serialized = makeSessionChains()
  return (event: EventEnvelope): void => {
    const notice = turnNotice(event)
    if (notice === undefined) return

    const sessionId = event.subjectId
    void serialized(sessionId, () => postBotNotice(services, fanout, sessionId, notice))
  }
}

interface BotConversationWindow {
  readonly before: number | undefined
  readonly limit: number
}

const botConversationPage = async (
  services: CodevisorServerServices,
  routeState: RouteState,
  sessionId: string,
  window: BotConversationWindow
): Promise<BotConversationPage> => {
  const page = await run(services.db.listBotMessages(sessionId, window.before, window.limit))
  return { ...page, working: hasLiveTurn(routeState, sessionId) }
}

const turnNotice = (event: EventEnvelope): string | undefined => {
  const payload = isRecord(event.payload) ? event.payload : {}
  if (event.kind === "session.error") return `Couldn't reply: ${String(payload.message)}`
  if (event.kind !== "session.updated" || payload.turnState !== "ended") return undefined

  return stopNotice(payload)
}

const stopNotice = (payload: Record<string, unknown>): string | undefined => {
  if (payload.stopKind === "usageLimit") return undefined
  return typeof payload.stopDetail === "string" ? payload.stopDetail : undefined
}

const postBotNotice = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  sessionId: string,
  text: string
): Promise<void> => {
  if ((await botForChat(services, sessionId)) === undefined) return
  if (await repeatsLatestMessage(services, sessionId, text)) return

  await postBotMessage(services, fanout, sessionId, { sender: "notice", text })
}

const repeatsLatestMessage = async (
  services: CodevisorServerServices,
  sessionId: string,
  text: string
): Promise<boolean> => {
  const [latest] = (await run(services.db.listBotMessages(sessionId, undefined, 1))).messages
  return latest?.sender === "notice" && latest.text === text
}

const makeSessionChains = () => {
  const chains = new Map<string, Promise<void>>()
  return (sessionId: string, step: () => Promise<void>): Promise<void> => {
    const next = (chains.get(sessionId) ?? Promise.resolve()).then(step).catch(swallowError)
    chains.set(sessionId, next)
    return next
  }
}
