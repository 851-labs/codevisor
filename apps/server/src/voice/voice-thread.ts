import { ThreadMessage, type Bot, type EventEnvelope } from "@codevisor/api"
import type { ThreadParty } from "@codevisor/db"
import { Schema } from "effect"

import { postThreadMessage } from "../routes/bot-threads.js"
import type { ThreadHost } from "../routes/thread-delivery.js"
import { run } from "../server-context.js"
import { field } from "../unknown-values.js"
import { voiceAgentOn } from "./voice-agent.js"

export interface VoiceThread {
  readonly earlier: ReadonlyArray<ThreadMessage>
  readonly messageBot: (text: string) => Promise<void>
  readonly botReply: (event: EventEnvelope) => ThreadMessage | undefined
}

export const EARLIER_MESSAGES = 12

export const voiceThreadWith = async (host: ThreadHost, bot: Bot): Promise<VoiceThread> => {
  const { db } = host.services
  const assistant = voiceAgentOn(host.config.id)
  const callee: ThreadParty = { kind: "bot", botId: bot.id }
  const existing = await run(db.findThread(assistant, callee))
  let threadId = existing?.threadId

  return {
    earlier: await earlierMessages(host, threadId),
    messageBot: async (text) => {
      const thread = await run(db.openThread(assistant, callee))
      threadId = thread.threadId
      await postThreadMessage(host, thread, assistant, text)
    },
    botReply: (event) => {
      if (event.kind !== "thread.message" || event.subjectId !== threadId) return undefined

      const message = Schema.decodeUnknownOption(ThreadMessage)(field(event.payload, "message"))
      if (message._tag === "None" || message.value.from.botId !== bot.id) return undefined
      return message.value
    }
  }
}

const earlierMessages = async (
  { services }: ThreadHost,
  threadId: string | undefined
): Promise<ReadonlyArray<ThreadMessage>> => {
  if (threadId === undefined) return []

  const page = await run(services.db.listThreadMessages(threadId, undefined, EARLIER_MESSAGES))
  return page.messages
}
