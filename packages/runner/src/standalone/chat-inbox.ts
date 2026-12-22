import { RunnerChatCommand, SealedChatCommand, type HubInboxItem } from "@codevisor/api"
import { openInboxItem } from "@codevisor/cloud-client"
import { chatAddress, chatCipher, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { openForDevice, parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import { Schema } from "effect"

import type { ChatBindings } from "./chat-bindings.js"
import type { ChatCommands } from "./chat-commands.js"
import type { StandaloneConfig } from "./standalone-config.js"

const decodeKey = Schema.decodeUnknownSync(
  Schema.Struct({ chatId: Schema.String, key: Schema.String })
)

export const runnerKeys = (
  config: Pick<StandaloneConfig, "deviceId" | "secretKey" | "chatKey">,
  bindings: Pick<ChatBindings, "sealedKey" | "rememberKey">
) => {
  const cached = new Map<string, string>()
  const unwrap = (chatId: string, raw: string) => {
    const sealed = parseSealedPackage(raw)
    const opened = openForDevice(config.secretKey, config.deviceId, sealed.sender, sealed)
    const saved = decodeKey(JSON.parse(new TextDecoder().decode(opened)))
    if (saved.chatId !== chatId) throw new Error("This key belongs to another chat")
    return saved.key
  }
  const keyFor = (chatId: string) => {
    const current = cached.get(chatId)
    if (current) return current
    const raw = bindings.sealedKey(chatId)
    if (!raw) return config.chatKey
    const key = unwrap(chatId, raw)
    cached.set(chatId, key)
    return key
  }
  const open = async ({ chatId, sealed, sealedKey }: SealedChatCommand) => {
    const key = sealedKey ? unwrap(chatId, sealedKey) : keyFor(chatId)
    const cipher = await chatCipher(fromBase64Url(key))
    const opened = await cipher.open(chatAddress(chatId, "command"), sealed)
    const command = decodeCommand(JSON.parse(opened))
    if (sealedKey) {
      bindings.rememberKey(chatId, sealedKey)
      cached.set(chatId, key)
    }
    return command
  }
  return { keyFor, open }
}

export interface ChatInboxOptions {
  readonly secretKey: string
  readonly open: ReturnType<typeof runnerKeys>["open"]
  readonly commands: Pick<ChatCommands, "run">
  readonly ack: (itemId: string) => void
  readonly log: (line: string) => void
}

const decodeEnvelope = Schema.decodeUnknownSync(SealedChatCommand)
const decodeCommand = Schema.decodeUnknownSync(RunnerChatCommand)

const runCommand = async (options: ChatInboxOptions, frame: HubInboxItem): Promise<void> => {
  if (frame.kind !== "chat-command") return
  const envelope = decodeEnvelope(openInboxItem(options.secretKey, frame))
  await options.commands.run(envelope.chatId, await options.open(envelope))
}

export const chatInbox = (options: ChatInboxOptions) => {
  const pending = new Set<Promise<void>>()
  let deferred: HubInboxItem[] | undefined

  const receive = (frame: HubInboxItem): void => {
    if (deferred) {
      deferred.push(frame)
      return
    }
    const task = runCommand(options, frame)
      .then(
        () => options.ack(frame.itemId),
        (cause: unknown) => {
          options.log(
            `A chat command couldn't run: ${cause instanceof Error ? cause.message : String(cause)}`
          )
          options.ack(frame.itemId)
        }
      )
      .finally(() => pending.delete(task))
    pending.add(task)
  }

  return Object.assign(receive, {
    drain: async (pause: () => Promise<void>) => {
      deferred = []
      try {
        await Promise.all(pending)
        await pause()
      } catch (cause) {
        const queued = deferred
        deferred = undefined
        queued.forEach(receive)
        throw cause
      }
    }
  })
}
