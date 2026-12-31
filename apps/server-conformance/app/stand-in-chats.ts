import { randomBytes, randomUUID } from "node:crypto"

import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"

import { type JsonFields } from "./reading.js"
import type { AnswerCloud, Asked, CloudAnswer, StandInCloud } from "./stand-in-cloud.js"

type Fields = JsonFields

export interface UploadedEvent {
  readonly seq: number
  readonly kind: string
  readonly payload: Fields
}

export interface StandInChat {
  readonly id: string
  readonly start: Fields
  readonly events: Array<UploadedEvent>
  readonly answers: Map<string, (body: Fields, query: URLSearchParams) => unknown>
  readonly asked: Array<{ readonly action: string; readonly query: string; readonly body: Fields }>
  journal: string
  through: number
  hasHistory: boolean
  modeId?: string
  goal?: Fields | null
  recovery?: Fields
}

const SESSION = /^\/api\/machine\/sessions\/([^/?]+)\/([^?]+)(\?.*)?$/
const CHAT = /^\/api\/machine\/chats\/([^/?]+)\/([^?]+)$/

export class Refused extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const isInOrder = ({ after, events }: Fields): boolean =>
  events.every(({ seq }: UploadedEvent, index: number) => seq > (events[index - 1]?.seq ?? after))

export const hostChats = async (cloud: StandInCloud, projectId: string, folder: string) => {
  const rawKey = randomBytes(32)
  const cipher = await chatCipher(rawKey)
  const chats = new Map<string, StandInChat>()
  const project = new Map<string, () => unknown>([["navigation", () => []]])

  const sealed = async (id: string, path: string, value: unknown): Promise<CloudAnswer> => ({
    value: { sealed: await cipher.seal(chatAddress(id, "session", path), JSON.stringify(value)) }
  })

  const accessOf = (chat: StandInChat): Fields => ({
    kind: "root",
    harnessId: chat.start.harnessId,
    assignmentId: chat.start.commandId,
    cwd: chat.start.cwd
  })

  const usual = (chat: StandInChat, action: string, body: Fields): unknown => {
    if (action === "controls") {
      return {
        start: chat.start,
        hasHistory: chat.hasHistory,
        modeId: chat.modeId,
        goal: chat.goal ?? null
      }
    }
    if (action === "agent-access") return accessOf(chat)
    if (action === "config") {
      const configSelections = { ...chat.start.configSelections, [body.configId]: body.value }
      Object.assign(chat.start, { configSelections })
      return { configId: body.configId, configSelections }
    }
    if (action === "events") return { revision: chat.through, events: [] }
    throw new Refused(404, `No stand-in answer for ${action}`)
  }

  const sessionAnswer = async (
    id: string,
    action: string,
    query: string,
    body: Fields
  ): Promise<CloudAnswer> => {
    const path = `/api/machine/sessions/${id}/${action}`
    if (id === projectId) return sealed(id, path, project.get(action)?.())
    const chat = chats.get(id)
    if (chat === undefined) return { status: 404, value: { error: "No such chat" } }
    chat.asked.push({ action, query, body })
    try {
      const own = chat.answers.get(action)
      if (own === undefined) return await sealed(id, path, usual(chat, action, body))
      return await sealed(id, path, await own(body, new URLSearchParams(query)))
    } catch (cause) {
      if (cause instanceof Refused) return { status: cause.status, value: { error: cause.message } }
      throw cause
    }
  }

  const upload = (chat: StandInChat, body: Fields): CloudAnswer => {
    if (chat.journal !== body.journal) Object.assign(chat, { journal: body.journal, through: 0 })
    if (!isInOrder(body)) return { status: 400, value: { error: "the events are out of order" } }
    if (body.after > chat.through) return { status: 409, value: { resendAfter: chat.through } }
    const news = body.events.filter(({ seq }: UploadedEvent) => seq > chat.through)
    chat.events.push(...news)
    chat.through = news.at(-1)?.seq ?? chat.through
    return { value: { through: chat.through } }
  }

  const answer: AnswerCloud = ({ path, body, key }: Asked) => {
    const session = SESSION.exec(path)
    if (session !== null) {
      const [, id = "", action = "", query = ""] = session
      return sessionAnswer(id, action, query, body)
    }
    const [, id = "", rest = ""] = CHAT.exec(path) ?? []
    const chat = chats.get(id)
    if (chat === undefined || key === undefined) return undefined
    if (rest === "events") return upload(chat, body)
    if (!rest.startsWith("recovery/")) return undefined
    if (chat.recovery === undefined) return { status: 404, value: {} }
    const address = chatAddress(id, "recovery", rest.slice("recovery/".length))
    return cipher
      .seal(address, JSON.stringify(chat.recovery))
      .then((text) => ({ value: { sealed: text } }))
  }
  cloud.answers.push(answer)

  const newChat = (more: Fields = {}): StandInChat => {
    const { harnessId = "codex", cwd = folder, configSelections } = more
    const start: Fields = { type: "start", commandId: randomUUID(), harnessId, cwd }
    if (configSelections !== undefined) start.configSelections = configSelections
    const chat = {
      id: randomUUID().toUpperCase(),
      start,
      events: [],
      answers: new Map(),
      asked: [],
      journal: "",
      through: 0,
      hasHistory: false
    }
    chats.set(chat.id, chat)
    return chat
  }

  const command = async (deviceId: string, chat: StandInChat, value: Fields): Promise<string> => {
    const text = await cipher.seal(chatAddress(chat.id, "command"), JSON.stringify(value))
    return cloud.drop(deviceId, "chat-command", { chatId: chat.id, sealed: text })
  }

  return { key: toBase64Url(rawKey), chats, project, newChat, command }
}

export type StandInChats = Awaited<ReturnType<typeof hostChats>>
