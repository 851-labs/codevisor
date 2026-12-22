import type { HubInboxItem, RunnerChatCommand } from "@codevisor/api"
import { generateDeviceKeyPair, openChannel, sealJson, toBase64Url } from "@codevisor/cloud-crypto"
import { chatAddress, chatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import { describe, expect, it, vi } from "vitest"

import type { ChatCommands } from "./chat-commands.js"
import { chatInbox, runnerKeys } from "./chat-inbox.js"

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
    open: runnerKeys(
      { deviceId: "target", secretKey: device.secretKey, chatKey: toBase64Url(key) },
      { sealedKey: () => undefined, rememberKey: () => undefined }
    ).open,
    commands: {
      run: async (chatId, command) => {
        ran.push([chatId, command])
        await run(chatId, command)
      }
    },
    ack: (itemId) => acked.push(itemId),
    log: (line) => logged.push(line)
  })
  return { receive, ran, acked, logged }
}

describe("chat command inbox", () => {
  it("keeps only the wrapped chat key across restarts and rejects a key meant for another chat", async () => {
    const stored = new Map<string, string>()
    const restart = () =>
      runnerKeys(
        { deviceId: "target", secretKey: device.secretKey, chatKey: "fresh" },
        { sealedKey: (id) => stored.get(id), rememberKey: (id, value) => stored.set(id, value) }
      )
    const sealedKey = JSON.stringify(
      sealForDevices(
        sender.secretKey,
        [{ deviceId: "target", publicKey: device.publicKey }],
        new TextEncoder().encode(JSON.stringify({ chatId: "one", key: toBase64Url(key) }))
      )
    )
    const command = { type: "prompt", promptId: "p", text: "continue" }
    const sealed = await (
      await chatCipher(key)
    ).seal(chatAddress("one", "command"), JSON.stringify(command))
    await expect(restart().open({ chatId: "two", sealedKey, sealed })).rejects.toThrow(
      "another chat"
    )
    await expect(restart().open({ chatId: "one", sealedKey, sealed })).resolves.toMatchObject(
      command
    )
    expect(stored.get("one")).toBe(sealedKey)
    expect(restart().keyFor("one")).toBe(toBase64Url(key))
    expect(restart().keyFor("two")).toBe("fresh")
    await expect(restart().open({ chatId: "one", sealed })).resolves.toMatchObject(command)
  })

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

it("leaves new commands unacknowledged during a drain and delivers them if the update aborts", async () => {
  const gate = Promise.withResolvers<void>()
  const { receive, ran, acked } = await inbox()
  const draining = receive.drain(() => gate.promise)
  receive(await commandItem("later", "chat", { type: "cancel", commandId: "cancel" }))
  expect(acked).toEqual([])
  gate.reject(new Error("busy"))
  await expect(draining).rejects.toThrow("busy")
  await receive.drain(async () => undefined)
  expect(acked).toEqual(["later"])
  expect(ran).toEqual([["chat", { type: "cancel", commandId: "cancel" }]])
})
