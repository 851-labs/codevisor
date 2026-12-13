import { CHAT_KEY_HEADER, RunnerChatCommand, SealedChatCommand } from "@codevisor/api"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { SELF } from "cloudflare:test"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import { BASE, authed, connectMachine, devLogin, type MachineSetup } from "./cloud-test-support.js"
import {
  connectInboxMachine,
  machineIdentity,
  openInboxItem,
  signUpUser
} from "./inbox-test-support.js"

const rawKey = new Uint8Array(32).fill(3)
const chatKey = toBase64Url(rawKey)

const post = (token: string, path: string, body: unknown, key = chatKey) =>
  SELF.fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { ...authed(token), [CHAT_KEY_HEADER]: key, "content-type": "application/json" },
    body: JSON.stringify(body)
  })

const nextCommand = async (machine: MachineSetup) => {
  for (;;) {
    const frame = await machine.reader.next()
    if (frame.t !== "inbox-item" || frame.kind !== "chat-command") continue
    const envelope = Schema.decodeUnknownSync(SealedChatCommand)(openInboxItem(machine, frame))
    const opened = await (
      await chatCipher(rawKey)
    ).open(chatAddress(envelope.chatId, "command"), envelope.sealed)
    return {
      chatId: envelope.chatId,
      command: Schema.decodeUnknownSync(RunnerChatCommand)(JSON.parse(opened))
    }
  }
}

describe("commands for a chat a runner runs", () => {
  it("starts the chat on the runner and sends it the chat's commands, sealed with the chat key", async () => {
    const token = await devLogin()
    const runner = await connectMachine(token, "sandbox-runner")
    const chatId = crypto.randomUUID()

    const started = await post(token, "/api/chats", {
      chatId,
      deviceId: runner.deviceId,
      harnessId: "claude",
      cwd: "/work"
    })
    expect(started.status).toBe(201)
    expect(await nextCommand(runner)).toMatchObject({
      chatId,
      command: { type: "start", harnessId: "claude", cwd: "/work" }
    })

    expect((await post(token, `/api/chats/${chatId}/cancel`, {})).status).toBe(202)
    expect((await nextCommand(runner)).command).toMatchObject({ type: "cancel" })
    const answer = { questionId: "q", outcome: "answered", answers: { pick: { answers: ["yes"] } } }
    expect((await post(token, `/api/chats/${chatId}/answer`, answer)).status).toBe(202)
    expect((await nextCommand(runner)).command).toMatchObject({ type: "answer", questionId: "q" })
    expect((await post(token, `/api/chats/${chatId}/mode`, { modeId: "plan" })).status).toBe(202)
    expect((await nextCommand(runner)).command).toMatchObject({ type: "setMode", modeId: "plan" })
  })

  it("refuses machines off the account, repeats, bad bodies, and other people's chats", async () => {
    const token = await devLogin()
    const runner = await connectMachine(token, "sandbox-runner")
    const chatId = crypto.randomUUID()
    const start = { chatId, deviceId: runner.deviceId, harnessId: "claude", cwd: "/work" }

    expect((await post(token, "/api/chats", { ...start, deviceId: "elsewhere" })).status).toBe(404)
    expect((await post(token, "/api/chats", { ...start, cwd: "" })).status).toBe(400)
    expect((await post(token, "/api/chats", start, "short")).status).toBe(400)
    expect((await post(token, "/api/chats", start)).status).toBe(201)
    expect((await post(token, "/api/chats", start)).status).toBe(409)
    expect((await post(token, `/api/chats/${chatId}/mode`, {})).status).toBe(400)

    const stranger = await signUpUser()
    expect((await post(stranger, `/api/chats/${chatId}/cancel`, {})).status).toBe(404)
  })

  it("refuses to start a chat on a machine that hasn't connected yet, and leaves nothing behind", async () => {
    const token = await devLogin()
    const identity = await machineIdentity(token)
    const start = {
      chatId: crypto.randomUUID(),
      deviceId: identity.deviceId,
      harnessId: "claude",
      cwd: "/w"
    }

    const early = await post(token, "/api/chats", start)
    expect(early.status).toBe(409)
    expect(await early.json()).toEqual({
      error: "That machine hasn't connected to Codevisor Cloud yet"
    })

    await connectInboxMachine(identity)
    expect((await post(token, "/api/chats", start)).status).toBe(201)
  })
})
