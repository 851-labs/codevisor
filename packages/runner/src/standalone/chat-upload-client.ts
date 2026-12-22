import { CHAT_KEY_HEADER } from "@codevisor/api"
import { Schema } from "effect"

import type { PostChatBatch } from "./chat-uploads.js"

const Committed = Schema.Struct({ through: Schema.Number })
const Resend = Schema.Struct({ resendAfter: Schema.Number })

export class UploadRefused extends Error {
  override readonly name = "UploadRefused"

  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export interface UploadClientOptions {
  readonly api: () => string
  readonly apiKey: string
  readonly keyFor: (chatId: string) => string
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}

export const chatUploadClient = (options: UploadClientOptions): PostChatBatch => {
  const fetchImpl = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000
  return async (chatId, batch) => {
    const response = await fetchImpl(
      `${options.api()}/api/machine/chats/${encodeURIComponent(chatId)}/events`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": options.apiKey,
          [CHAT_KEY_HEADER]: options.keyFor(chatId)
        },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(timeoutMs)
      }
    )
    const body: unknown = await response.json().catch(() => undefined)
    if (response.status === 200 && Schema.is(Committed)(body)) {
      return { kind: "committed", through: body.through }
    }
    if (response.status === 409 && Schema.is(Resend)(body)) {
      return { kind: "resend", after: body.resendAfter }
    }
    const message = Reflect.get(Object(body), "error")
    throw new UploadRefused(
      response.status,
      typeof message === "string" ? message : `The cloud answered ${String(response.status)}`
    )
  }
}
