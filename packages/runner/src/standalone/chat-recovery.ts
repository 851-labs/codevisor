import { CHAT_KEY_HEADER, RunnerChatRecovery } from "@codevisor/api"
import { chatAddress, chatCipher, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { Schema } from "effect"

import type { ChatCommandsOptions } from "./chat-commands.js"
import type { UploadClientOptions } from "./chat-upload-client.js"

const decodeEnvelope = Schema.decodeUnknownSync(Schema.Struct({ sealed: Schema.String }))
const decodeRecovery = Schema.decodeUnknownSync(RunnerChatRecovery)

export const chatRecoveryClient =
  (options: UploadClientOptions): ChatCommandsOptions["recover"] =>
  async (chatId, promptId) => {
    const path = `/api/machine/chats/${encodeURIComponent(chatId)}/recovery/${encodeURIComponent(promptId)}`
    const key = options.keyFor(chatId)
    const response = await (options.fetch ?? fetch)(options.api() + path, {
      headers: { "x-api-key": options.apiKey, [CHAT_KEY_HEADER]: key },
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000)
    })
    if (response.status === 404 || response.status === 409) return undefined
    if (!response.ok)
      throw new Error(`Cloud couldn't restore the chat (${String(response.status)})`)
    const { sealed } = decodeEnvelope(await response.json())
    const cipher = await chatCipher(fromBase64Url(key))
    const raw = await cipher.open(chatAddress(chatId, "recovery", promptId), sealed)
    return decodeRecovery(JSON.parse(raw))
  }
