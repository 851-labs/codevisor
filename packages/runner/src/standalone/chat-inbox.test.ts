import type { HubInboxItem, RunnerChatCommand } from "@codevisor/api"
import { generateDeviceKeyPair, openChannel, sealJson, toBase64Url } from "@codevisor/cloud-crypto"
import { chatAddress, chatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import { describe, expect, it, vi } from "vitest"

import type { ChatCommands } from "./chat-commands.js"
import { chatInbox } from "./chat-inbox.js"

const device = generateDeviceKeyPair()
const sender = generateDeviceKeyPair()
const key = new Uint8Array(32).fill(7)

const itemFor = (
  itemId: string,
  payload: unknown,
  kind: HubInboxItem["kind"] = "chat-command"
): HubInboxItem => {
  const opened = openChannel(sender.secretKey, device.publicKey)
  return {
    t: "inbox-item",
    itemId,
    kind,
    sender: sender.publicKey,
    ephemeralKey: opened.ephemeralPublicKey,
    sealed: toBase64Url(sealJson(opened.cipher, itemId, "opener-to-responder", 0, payload))
  }
}

const commandItem = async (itemId: string, chatId: string, command: unknown) => {
  const cipher = await chatCipher(key)
  return itemFor(itemId, {
    chatId,
    sealed: await cipher.seal(chatAddress(chatId, "command"), JSON.stringify(command))
  })
}

const inbox = async (run: ChatCommands["run"] = async () => undefined) => {
  const ran: Array<readonly [string, RunnerChatCommand]> = []
  const acked: Array<string> = []
  const logged: Array<string> = []
  const receive = chatInbox({
    secretKey: device.secretKey,
    cipher: await chatCipher(key),
    commands: {
      run: async (chatId, command) => {
        ran.push([chatId, command])
        await run(chatId, command)
      },
      settleLostTurns: async () => undefined,
      idle: async () => undefined
    },
    ack: (itemId) => acked.push(itemId),
    log: (line) => logged.push(line)
  })
  return { receive, ran, acked, logged }
}

describe("chat command inbox", () => {
  it("opens a sealed command, runs it for its chat, then acknowledges the item", async () => {
    const { receive, ran, acked } = await inbox()
    receive(await commandItem("item-1", "chat", { type: "cancel", commandId: "c" }))

    await vi.waitFor(() => expect(acked).toEqual(["item-1"]))
    expect(ran).toEqual([["chat", { type: "cancel", commandId: "c" }]])
  })

  it("acknowledges a command it can't run so it isn't delivered forever", async () => {
    const { receive, ran, acked, logged } = await inbox(async () => {
      throw new Error("no such session")
    })
    receive(await commandItem("item-2", "chat", { type: "cancel", commandId: "c" }))
    receive(await commandItem("item-3", "chat", { type: "unknown" }))
    receive(itemFor("item-4", { chatId: "chat", sealed: "tampered" }))

    await vi.waitFor(() => expect(acked).toHaveLength(3))
    expect(ran).toHaveLength(1)
    expect(logged).toHaveLength(3)
  })

  it("leaves items that aren't chat commands alone", async () => {
    const { receive, ran, acked } = await inbox()
    receive(itemFor("item-5", { url: "https://example.com" }, "webhook"))

    await vi.waitFor(() => expect(acked).toEqual(["item-5"]))
    expect(ran).toEqual([])
  })
})
