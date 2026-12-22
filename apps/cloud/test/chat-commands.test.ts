import {
  CHAT_KEY_HEADER,
  EventEnvelope,
  OpenSessionResponse,
  PromptAcceptedResponse,
  TranscriptPage,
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

const sessionClient = (machine: MachineSetup, id = crypto.randomUUID().toUpperCase()) => {
  const projectId = crypto.randomUUID()
  const path = `/api/machine/sessions/${id}/`
  const request = (route: string, body?: unknown, key = chatKey) =>
    SELF.fetch(BASE + path + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "x-api-key": machine.apiKey,
        [CHAT_KEY_HEADER]: key,
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    })
  const call = async (route: string, body?: unknown): Promise<unknown> => {
    const response = await request(route, body)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { sealed } = Schema.decodeUnknownSync(Schema.Struct({ sealed: Schema.String }))(
      await response.json()
    )
    const cipher = await chatCipher(rawKey)
    return JSON.parse(
      await cipher.open(chatAddress(id, "session", path + route.split("?")[0]), sealed)
    )
  }
  const session = {
    id,
    projectId,
    harnessId: "codex",
    title: "Private chat",
    origin: "codevisor",
    workspaceId: crypto.randomUUID(),
    deferAgentSession: true
  }
  const project = { id: projectId, folderPath: "/work", name: "Example" }
  return { id, request, call, session, project }
}

describe("native chat on a standalone runner", () => {
  it("reconnects only the verified replacement and runs the queued message once", async () => {
    const token = await devLogin()
    const source = await connectMachine(token, "lost")
    const target = await connectMachine(token, "replacement")
    const other = await connectMachine(token, "unrelated")
    const { id, call, project, session } = sessionClient(source)
    const replacement = sessionClient(target, id)
    await call("open", { session, project })
    await call("prompt", { text: "never repeat" })
    await call("prompt", { text: "next" })
    const [chat] = await testDb().select().from(cloudChat).where(eq(cloudChat.chatId, id))
    const sandboxId = crypto.randomUUID()
    const record = {
      id: sandboxId,
      createdOn: "codevisor-cloud",
      state: "ready",
      deviceId: target.deviceId,
      previousDeviceIds: [source.deviceId]
    }
    await testDb()
      .insert(sandboxRecord)
      .values({
        userId: chat!.userId,
        id: sandboxId,
        record: JSON.stringify(record),
        updatedAt: Date.now()
      })
    expect((await replacement.request("open", { session })).status).toBe(409)
    expect(
      (
        await SELF.fetch(BASE + "/api/machine/self", {
          method: "DELETE",
          headers: { "x-api-key": source.apiKey }
        })
      ).status
    ).toBe(200)
    expect((await sessionClient(other, id).request("open", { session })).status).toBe(404)
    expect(
      (await replacement.request("open", { session }, toBase64Url(new Uint8Array(32)))).status
    ).toBe(403)
    const reopened = Schema.decodeUnknownSync(OpenSessionResponse)(
      await replacement.call("open", { session })
    )
    expect(reopened.session.serverId).toBe(target.deviceId)
    expect(
      reopened.transcript.items.filter((row) => row.role === "user").map((row) => row.text)
    ).toEqual(["never repeat", "next"])
    expect((await nextCommand(target)).command).toMatchObject({ type: "prompt", text: "next" })
    await replacement.call("open", { session })
    await replacement.call("cancel", {})
    expect((await nextCommand(target)).command.type).toBe("cancel")
  })
  it("opens on demand, retries a send, replays committed events, and reopens from Cloud", async () => {
    const machine = await connectMachine(await devLogin(), "native")
    const { id, call, session, project } = sessionClient(machine)
    const open = Schema.decodeUnknownSync(OpenSessionResponse)
    const initial = open(await call("open", { session, project }))
    expect(initial.runtime).toEqual({ sessionId: id, configOptions: [] })
    expect(initial.session).toMatchObject({
      id,
      workspaceId: session.workspaceId,
      cwd: "/work",
      serverId: machine.deviceId
    })
    expect(initial.transcript).toMatchObject({ items: [], eventCursor: 0 })
    const messageId = crypto.randomUUID()
    const prompt = { text: "Save this", messageId, clientActionId: crypto.randomUUID() }
    const accepted = Schema.decodeUnknownSync(PromptAcceptedResponse)(await call("prompt", prompt))
    expect(accepted).toEqual({ sessionId: id, accepted: true, delivered: "sent" })
    expect((await nextCommand(machine)).command).toMatchObject({
      type: "prompt",
      promptId: messageId
    })
    expect((await recovery(machine, id, messageId)).status).toBe(200)
    expect(await call("prompt", prompt)).toEqual(accepted)
    expect((await finishTurn(machine, id)).status).toBe(200)
    expect(await call("prompt", prompt)).toEqual(accepted)
    const reopened = open(
      await call("open", { session: { ...session, title: "New Chat" }, transcriptLimit: 1 })
    )
    expect(reopened.session.title).toBe("Private chat")
    expect(reopened.runtime).toEqual({ sessionId: id, configOptions: [] })
    expect(reopened.transcript.items).toMatchObject([{ role: "assistant", text: "Saved the code" }])
    expect(reopened.transcript.hasMore).toBe(true)
    const older = Schema.decodeUnknownSync(TranscriptPage)(
      await call(`transcript?before=${reopened.transcript.nextBefore}`)
    )
    expect(older.items).toMatchObject([{ role: "user", text: "Save this", messageId }])
    expect(older.hasMore).toBe(false)
    const replay = Schema.decodeUnknownSync(
      Schema.Struct({ revision: Schema.Number, events: Schema.Array(EventEnvelope) })
    )
    const { revision, events } = replay(await call("events?since=0"))
    expect(revision).toBe(reopened.transcript.eventCursor)
    expect(events.map((e) => e.id)).toEqual(
      Array.from({ length: revision }, (_, index) => index + 1)
    )
    expect(events.some((e) => e.kind === "session.output" && e.subjectId === id)).toBe(true)
    expect(replay(await call("events?since=1")).events).toEqual(events.slice(1))
    expect(replay(await call("events?since=" + String(revision))).events).toEqual([])
    expect(await call("read", { throughSequence: revision })).toMatchObject({ unreadCount: 0 })
    const next = { clientActionId: crypto.randomUUID(), text: "next" }
    expect(await call("prompt", next)).toMatchObject({ delivered: "sent" })
    const queued = { clientActionId: crypto.randomUUID(), text: "queued", delivery: "steer" }
    const expected = {
      queueItemId: queued.clientActionId,
      delivered: "queued",
      steerDeclined: true
    }
    expect(await call("prompt", queued)).toMatchObject(expected)
    expect(await call("prompt", queued)).toMatchObject(expected)
    expect((await nextCommand(machine)).command).toMatchObject({
      type: "prompt",
      promptId: next.clientActionId
    })
    await call("cancel", {})
    expect((await nextCommand(machine)).command.type).toBe("cancel")
  })
  it("keeps chats bound to their device and key and rejects inconsistent requests", async () => {
    const token = await devLogin()
    const first = await connectMachine(token, "owner")
    const other = await connectMachine(token, "other")
    const { id, request, session, project } = sessionClient(first)
    expect((await request("open", { session })).status).toBe(404)
    expect((await request("open", { session, project: { ...project, id: "other" } })).status).toBe(
      400
    )
    expect((await request("open", { session, project })).status).toBe(200)
    const wrong = sessionClient(other, id)
    expect((await wrong.request("open", { session, project })).status).toBe(404)
    expect((await wrong.request("transcript")).status).toBe(404)
    expect((await wrong.request("prompt", { text: "not mine" })).status).toBe(404)
    expect((await request("transcript", undefined, toBase64Url(new Uint8Array(32)))).status).toBe(
      403
    )
    expect((await request("events?since=-1")).status).toBe(400)
    expect((await request("prompt", { text: "  " })).status).toBe(400)
    expect((await request("read", { throughSequence: -1 })).status).toBe(400)
    expect((await request("open", { session: { ...session, projectId: "new" } })).status).toBe(409)
  })
})
