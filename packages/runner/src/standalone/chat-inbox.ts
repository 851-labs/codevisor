import { RunnerChatCommand, SealedChatCommand, type HubInboxItem } from "@codevisor/api"
import { openInboxItem } from "@codevisor/cloud-client"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import { Schema } from "effect"

import type { ChatCommands } from "./chat-commands.js"

export interface ChatInboxOptions {
  readonly secretKey: string
  readonly cipher: ChatCipher
  readonly commands: ChatCommands
  readonly ack: (itemId: string) => void
  readonly log: (line: string) => void
}

const decodeEnvelope = Schema.decodeUnknownSync(SealedChatCommand)
const decodeCommand = Schema.decodeUnknownSync(RunnerChatCommand)

const runCommand = async (options: ChatInboxOptions, frame: HubInboxItem): Promise<void> => {
  if (frame.kind !== "chat-command") return
  const envelope = decodeEnvelope(openInboxItem(options.secretKey, frame))
  const opened = await options.cipher.open(chatAddress(envelope.chatId, "command"), envelope.sealed)
  await options.commands.run(envelope.chatId, decodeCommand(JSON.parse(opened)))
}

export const chatInbox =
  (options: ChatInboxOptions) =>
  (frame: HubInboxItem): void => {
    void runCommand(options, frame).then(
      () => options.ack(frame.itemId),
      (cause: unknown) => {
        options.log(
          `A chat command couldn't run: ${cause instanceof Error ? cause.message : String(cause)}`
        )
        options.ack(frame.itemId)
      }
    )
  }
