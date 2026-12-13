import { describe, expect, it } from "vitest"

import { chatAddress, chatCipher, ChatKeyRejected } from "./chat-cipher.js"

const key = (fill: number) => new Uint8Array(32).fill(fill)

describe("chat cipher", () => {
  it("opens what it sealed at the same address only", async () => {
    const cipher = await chatCipher(key(1))
    const address = chatAddress("chat", "item", 3)
    const sealed = await cipher.seal(address, "hello")

    expect(address).toBe("chat/item/3")
    await expect(cipher.open(address, sealed)).resolves.toBe("hello")
    await expect(cipher.open(chatAddress("chat", "item", 4), sealed)).rejects.toBeInstanceOf(
      ChatKeyRejected
    )
    await expect((await chatCipher(key(2))).open(address, sealed)).rejects.toBeInstanceOf(
      ChatKeyRejected
    )
  })

  it("refuses a key that isn't 32 bytes", async () => {
    await expect(chatCipher(new Uint8Array(16))).rejects.toBeInstanceOf(ChatKeyRejected)
  })
})
