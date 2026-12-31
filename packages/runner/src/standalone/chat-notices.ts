import { createReadStream } from "node:fs"

import { SessionSummary, type AttachmentRef } from "@codevisor/api"
import { Schema } from "effect"

import type { makeRunnerFiles } from "./runner-files.js"
import type { sessionRequest } from "./session-routes.js"

export interface ChatNoticeFile {
  readonly name: string
  readonly mimeType: string
  readonly path: string
}

export interface ChatNotice {
  readonly id: string
  readonly text: string
  readonly files: ReadonlyArray<ChatNoticeFile>
}

export type NotifyChat = (chatId: string, notice: ChatNotice) => Promise<void>

interface Options {
  readonly projectId: string
  readonly request: ReturnType<typeof sessionRequest>
  readonly save: ReturnType<typeof makeRunnerFiles>["save"]
  readonly log: (line: string) => void
}

export const chatNotifier = (options: Options): NotifyChat => {
  const { request, log } = options
  return async (chatId, { id, text, files }) => {
    try {
      const cloudId = await cloudChatId(options, chatId)
      const attachments = await uploaded(options, files)
      const prompt = { messageId: id, text, attachments, delivery: "steer" }
      await request(cloudId, "prompt", "?event=1", prompt)
    } catch (cause) {
      log(`Could not notify chat ${chatId}: ${String(cause)}`)
    }
  }
}

const cloudChatId = async ({ request, projectId }: Options, chatId: string): Promise<string> => {
  const chats = decodeChats(await request(projectId, "navigation", ""))
  return chats.find((chat) => chat.id.toLowerCase() === chatId.toLowerCase())?.id ?? chatId
}

const decodeChats = Schema.decodeUnknownSync(Schema.Array(SessionSummary))

const uploaded = async (
  { save, log }: Options,
  files: ReadonlyArray<ChatNoticeFile>
): Promise<ReadonlyArray<AttachmentRef>> => {
  const refs: Array<AttachmentRef> = []
  for (const { name, mimeType, path } of files) {
    try {
      const saved = await save(createReadStream(path), name, mimeType, true)
      const { id: fileId, sizeBytes, kind } = saved
      refs.push({ fileId, name: saved.name, mimeType: saved.mimeType, sizeBytes, kind })
    } catch (cause) {
      log(`Could not attach ${name}: ${String(cause)}`)
    }
  }
  return refs
}
