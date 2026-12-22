import {
  CHAT_KEY_HEADER,
  RunnerChatCommand,
  RunnerChatRecovery,
  SealedChatCommand
} from "@codevisor/api"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { openForDevice, parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import { cloudChat, sandboxRecord } from "@codevisor/cloud-db/schema"
import { SELF } from "cloudflare:test"
import { eq } from "drizzle-orm"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import { BASE, authed, connectMachine, devLogin, type MachineSetup } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"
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
      sealedKey: envelope.sealedKey,
      command: Schema.decodeUnknownSync(RunnerChatCommand)(JSON.parse(opened))
    }
  }
}

const recovery = (machine: MachineSetup, chatId: string, promptId: string, key = chatKey) =>
  SELF.fetch(`${BASE}/api/machine/chats/${chatId}/recovery/${promptId}`, {
    headers: { "x-api-key": machine.apiKey, [CHAT_KEY_HEADER]: key }
  })

const finishTurn = (machine: MachineSetup, chatId: string) =>
  SELF.fetch(`${BASE}/api/machine/chats/${chatId}/events`, {
    method: "POST",
    headers: {
      "x-api-key": machine.apiKey,
      [CHAT_KEY_HEADER]: chatKey,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      journal: "first",
      after: 0,
      events: [
        { seq: 1, kind: "session.updated", payload: { turnState: "started", turnId: "one" } },
        {
          seq: 2,
          kind: "session.output",
          payload: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Saved the code" }
          }
        },
        {
          seq: 3,
          kind: "session.updated",
          payload: { turnState: "ended", turnId: "one", stopReason: "end_turn" }
        }
      ]
    })
  })

describe("commands for a chat a runner runs", () => {
  it("follows the replacement on an ordinary prompt, preserving the queue and sealing its key for the new device", async () => {
    const token = await devLogin()
    const source = await connectMachine(token, "retiring")
    const target = await connectMachine(token, "new")
    const chatId = crypto.randomUUID()
    const path = `/api/chats/${chatId}/prompts`
    expect(
      (
        await post(token, "/api/chats", {
          chatId,
          deviceId: source.deviceId,
          harnessId: "codex",
          cwd: "/work"
        })
      ).status
    ).toBe(201)
    expect((await post(token, path, { text: "first" })).status).toBe(202)
    expect((await post(token, path, { text: "queued" })).status).toBe(202)
    const [row] = await testDb().select().from(cloudChat).where(eq(cloudChat.chatId, chatId))
    const id = crypto.randomUUID()
    const record = {
      id,
      state: "ready",
      createdOn: "codevisor-cloud",
      deviceId: target.deviceId,
      previousDeviceIds: [source.deviceId]
    }
    await testDb()
      .insert(sandboxRecord)
      .values({ userId: row!.userId, id, record: JSON.stringify(record), updatedAt: Date.now() })
    expect((await post(token, path, { text: "too soon" })).status).toBe(409)
    const removed = await SELF.fetch(BASE + "/api/machine/self", {
      method: "DELETE",
      headers: { "x-api-key": source.apiKey }
    })
    expect(removed.status).toBe(200)
    expect(
      (await post(token, path, { text: "wrong key" }, toBase64Url(new Uint8Array(32)))).status
    ).toBe(403)
    expect((await post(token, path, { text: "third" })).status).toBe(202)
    const next = await nextCommand(target)
    expect(next.command).toMatchObject({ type: "prompt", text: "queued" })
    const sealed = parseSealedPackage(next.sealedKey!)
    expect(sealed.recipients.map((item) => item.deviceId)).toEqual([target.deviceId])
    const bytes = openForDevice(target.keys.secretKey, target.deviceId, sealed.sender, sealed)
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({ chatId, key: chatKey })
    expect((await finishTurn(target, chatId)).status).toBe(200)
    expect((await nextCommand(target)).command).toMatchObject({ type: "prompt", text: "third" })
  })

  it("moves an idle chat and opens its sealed context only on the new runner for the current prompt", async () => {
    const token = await devLogin()
    const source = await connectMachine(token, "first")
    const target = await connectMachine(token, "replacement")
    const chatId = crypto.randomUUID()
    const path = `/api/chats/${chatId}`
    const setup = {
      chatId,
      deviceId: source.deviceId,
      harnessId: "codex",
      cwd: "/work",
      configSelections: { model: "chosen" }
    }
    expect((await post(token, "/api/chats", setup)).status).toBe(201)
    const original = (await nextCommand(source)).command
    const move = { fromDeviceId: source.deviceId, deviceId: target.deviceId, cwd: "/new" }
    const otherKey = toBase64Url(new Uint8Array(32).fill(9))
    expect((await post(token, path + "/transfer", move, otherKey)).status).toBe(403)
    expect((await post(token, path + "/transfer", { ...move, deviceId: "unknown" })).status).toBe(
      404
    )
    expect((await post(token, path + "/prompts", { text: "Remember PEAR-62" })).status).toBe(202)
    expect((await post(token, path + "/transfer", move)).status).toBe(409)
    expect((await finishTurn(source, chatId)).status).toBe(200)
    expect((await post(token, path + "/transfer", move)).status).toBe(200)
    expect((await post(token, path + "/transfer", move)).status).toBe(409)
    expect((await finishTurn(source, chatId)).status).toBe(403)
    const promptId = crypto.randomUUID()
    expect((await post(token, path + "/prompts", { promptId, text: "What was it?" })).status).toBe(
      202
    )
    const { command } = await nextCommand(target)
    expect(command).toMatchObject({ type: "prompt", promptId })
    expect((await recovery(source, chatId, promptId)).status).toBe(404)
    expect((await recovery(target, chatId, promptId, otherKey)).status).toBe(403)
    expect((await recovery(target, chatId, "stale")).status).toBe(409)
    const response = await recovery(target, chatId, promptId)
    expect(response.status).toBe(200)
    const { sealed } = Schema.decodeUnknownSync(Schema.Struct({ sealed: Schema.String }))(
      await response.json()
    )
    const raw = await (
      await chatCipher(rawKey)
    ).open(chatAddress(chatId, "recovery", promptId), sealed)
    const { start, recap } = Schema.decodeUnknownSync(RunnerChatRecovery)(JSON.parse(raw))
    expect(start).toMatchObject({
      harnessId: "codex",
      cwd: "/new",
      configSelections: setup.configSelections
    })
    expect(original).not.toMatchObject({ commandId: start.commandId })
    expect(command).toMatchObject({ assignmentId: start.commandId })
    expect(recap).toContain("User: Remember PEAR-62")
    expect(recap).toContain("Assistant: Saved the code")
    expect(recap).not.toContain("What was it?")
  })

  it("interrupts a removed runner's lost turn and dispatches only the next queued prompt", async () => {
    const token = await devLogin()
    const source = await connectMachine(token, "lost")
    const target = await connectMachine(token, "replacement")
    const chatId = crypto.randomUUID()
    const path = `/api/chats/${chatId}`
    expect(
      (
        await post(token, "/api/chats", {
          chatId,
          deviceId: source.deviceId,
          harnessId: "codex",
          cwd: "/work"
        })
      ).status
    ).toBe(201)
    expect((await post(token, path + "/prompts", { text: "first" })).status).toBe(202)
    expect((await post(token, path + "/prompts", { text: "second" })).status).toBe(202)
    const removed = await SELF.fetch(BASE + "/api/machine/self", {
      method: "DELETE",
      headers: { "x-api-key": source.apiKey }
    })
    expect(removed.status).toBe(200)
    const moved = await post(token, path + "/transfer", {
      fromDeviceId: source.deviceId,
      deviceId: target.deviceId
    })
    expect(await moved.json()).toMatchObject({ interrupted: true })
    expect((await nextCommand(target)).command).toMatchObject({ type: "prompt", text: "second" })
  })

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
