import { CHAT_KEY_HEADER, RunnerChatCommand, SealedChatCommand } from "@codevisor/api"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { SELF } from "cloudflare:test"
import { Schema } from "effect"
import { expect, onTestFinished } from "vitest"

import {
  BASE,
  connectApp,
  connectMachine,
  disconnect,
  type AppSetup,
  type MachineSetup
} from "./cloud-test-support.js"
import { openInboxItem } from "./inbox-test-support.js"

export const connectChatMachine = async (token: string, name: string): Promise<MachineSetup> => {
  const machine = await connectMachine(token, name)
  onTestFinished(() => disconnect(token, machine.socket, "finished"))
  return machine
}

export const connectChatApp = async (token: string): Promise<AppSetup> => {
  const app = await connectApp(token)
  onTestFinished(() => disconnect(token, app.socket, "finished"))
  return app
}

export const rawKey = new Uint8Array(32).fill(3)
export const chatKey = toBase64Url(rawKey)

export const nextCommand = async (machine: MachineSetup) => {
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

export const uploadEvents = (
  machine: MachineSetup,
  chatId: string,
  journal: string,
  events: ReadonlyArray<{ seq: number; kind: string; payload: unknown }>
) =>
  SELF.fetch(`${BASE}/api/machine/chats/${chatId}/events`, {
    method: "POST",
    headers: {
      "x-api-key": machine.apiKey,
      [CHAT_KEY_HEADER]: chatKey,
      "content-type": "application/json"
    },
    body: JSON.stringify({ journal, after: 0, events })
  })

export const uploadTurn = (machine: MachineSetup, chatId: string, finished: boolean) =>
  uploadEvents(
    machine,
    chatId,
    finished ? "first" : "interrupted",
    [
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
    ].slice(0, finished ? 3 : 2)
  )

export const finishTurn = (machine: MachineSetup, chatId: string) =>
  uploadTurn(machine, chatId, true)

export const sessionClient = (machine: MachineSetup, id = crypto.randomUUID().toUpperCase()) => {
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
