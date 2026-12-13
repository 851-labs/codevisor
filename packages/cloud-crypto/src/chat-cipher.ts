import { fromBase64Url, toBase64Url } from "./index.js"

export { fromBase64Url, toBase64Url } from "./index.js"

const NONCE_BYTES = 12

export const chatAddress = (chatId: string, ...parts: ReadonlyArray<string | number>): string =>
  [chatId, ...parts].join("/")

export interface ChatCipher {
  readonly seal: (address: string, plaintext: string) => Promise<string>
  readonly open: (address: string, sealed: string) => Promise<string>
}

export class ChatKeyRejected extends Error {
  override readonly name = "ChatKeyRejected"

  constructor() {
    super("This chat's key doesn't open its stored rows")
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const chatCipher = async (rawKey: Uint8Array): Promise<ChatCipher> => {
  if (rawKey.length !== 32) throw new ChatKeyRejected()
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(rawKey), "AES-GCM", false, [
    "encrypt",
    "decrypt"
  ])
  return {
    seal: async (address, plaintext) => {
      const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
      const sealed = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: nonce, additionalData: encoder.encode(address) },
          key,
          encoder.encode(plaintext)
        )
      )
      const combined = new Uint8Array(NONCE_BYTES + sealed.length)
      combined.set(nonce)
      combined.set(sealed, NONCE_BYTES)
      return toBase64Url(combined)
    },
    open: async (address, sealed) => {
      const combined = Uint8Array.from(fromBase64Url(sealed))
      try {
        const plaintext = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: combined.subarray(0, NONCE_BYTES),
            additionalData: encoder.encode(address)
          },
          key,
          combined.subarray(NONCE_BYTES)
        )
        return decoder.decode(plaintext)
      } catch {
        throw new ChatKeyRejected()
      }
    }
  }
}
