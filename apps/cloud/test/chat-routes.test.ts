import { applyChatBatch, noPlatformWork, rowsChatStore } from "@codevisor/chat-core"
import {
  conformanceScript,
  emptyMemoryChat,
  memoryChatRows,
  renderChatItem
} from "@codevisor/chat-store"
import { fromBase64Url, toBase64Url } from "@codevisor/cloud-crypto"
import * as schema from "@codevisor/cloud-db/schema"
import { SELF } from "cloudflare:test"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"

import { chatCipher } from "../src/chats/chat-cipher.js"
import { chatAddress } from "../src/chats/chat-flush.js"
import { CHAT_KEY_HEADER } from "../src/chats/chat-routes.js"
import { BASE, connectMachine, devLogin } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"

const chatKey = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)))

const batch = (after: number, seqs: ReadonlyArray<number>) => ({
  journal: "journal-1",
  after,
  events: seqs.map((seq) => ({
    seq,
    ...conformanceScript[(seq - 1) % conformanceScript.length]!,
    createdAt: "2026-01-01T00:00:00.000Z"
  }))
})

const Page = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ itemId: Schema.String, position: Schema.Number, rendered: Schema.String })
  ),
  nextBefore: Schema.optional(Schema.Number)
})

const decodePage = Schema.decodeUnknownSync(Page)

const decodeRendered = Schema.decodeUnknownSync(
  Schema.Struct({
    text: Schema.String,
    textResource: Schema.optional(Schema.Struct({ itemId: Schema.String, entryKey: Schema.String }))
  })
)

const decodeBody = Schema.decodeUnknownSync(
  Schema.Struct({
    position: Schema.Number,
    sealed: Schema.String,
    nextPosition: Schema.optional(Schema.Number)
  })
)

const decodeAttentionBody = Schema.decodeUnknownSync(
  Schema.Struct({
    attention: Schema.Struct({
      revision: Schema.Number,
      lastSeenRevision: Schema.Number,
      unread: Schema.Number,
      working: Schema.Boolean,
      errored: Schema.Boolean
    })
  })
)

const decodeAccepted = Schema.decodeUnknownSync(
  Schema.Struct({ promptId: Schema.String, delivered: Schema.Literals(["sent", "queued"]) })
)

const comparable = (items: ReadonlyArray<Record<string, unknown>>) =>
  items.map(
    ({
      id: _id,
      createdAt: _created,
      updatedAt: _updated,
      startedAt: _started,
      endedAt: _ended,
      textResource: _text,
      planResource: _plan,
      ...item
    }) => item
  )

const turn = (seq: number, payload: Record<string, unknown>) => ({
  seq,
  kind: "session.updated",
  payload,
  createdAt: "2026-01-01T00:00:00.000Z"
})

const send = (apiKey: string, key: string, chatId: string, body: unknown) =>
  SELF.fetch(`${BASE}/api/machine/chats/${chatId}/events`, {
    method: "POST",
    headers: { "x-api-key": apiKey, [CHAT_KEY_HEADER]: key, "content-type": "application/json" },
    body: JSON.stringify(body)
  })

describe("a sandbox sending its chat's events", () => {
  it("stores each batch once, and asks for a resend when events are missing", async () => {
    const machine = await connectMachine(await devLogin(), "sandbox-runner")
    const key = chatKey()
    const chatId = crypto.randomUUID()

    const first = await send(machine.apiKey, key, chatId, batch(0, [2, 5, 9]))
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ through: 9 })

    const replay = await send(machine.apiKey, key, chatId, batch(0, [2, 5, 9, 12]))
    expect(await replay.json()).toEqual({ through: 12 })

    const gap = await send(machine.apiKey, key, chatId, batch(20, [21]))
    expect(gap.status).toBe(409)
    expect(await gap.json()).toEqual({ resendAfter: 12 })
  })

  it("refuses a missing or wrong key, another machine, and malformed batches", async () => {
    const token = await devLogin()
    const runner = await connectMachine(token, "sandbox-runner")
    const other = await connectMachine(token, "other-machine")
    const key = chatKey()
    const chatId = crypto.randomUUID()
    expect((await send(runner.apiKey, key, chatId, batch(0, [1, 2]))).status).toBe(200)

    expect((await send(other.apiKey, key, chatId, batch(2, [3]))).status).toBe(403)
    expect((await send(runner.apiKey, chatKey(), chatId, batch(2, [3, 4]))).status).toBe(403)
    expect((await send(runner.apiKey, "short", chatId, batch(2, [3]))).status).toBe(400)
    expect((await send(runner.apiKey, key, chatId, { journal: "j" })).status).toBe(400)
    expect((await send(runner.apiKey, key, chatId, batch(5, [4]))).status).toBe(400)
    const unsigned = await SELF.fetch(`${BASE}/api/machine/chats/${chatId}/events`, {
      method: "POST",
      body: "{}"
    })
    expect(unsigned.status).toBe(401)
  })

  it("pages its rendered items back to the account's devices, sealed with the chat key", async () => {
    const token = await devLogin()
    const runner = await connectMachine(token, "sandbox-runner")
    const key = chatKey()
    const chatId = crypto.randomUUID()
    const seqs = conformanceScript.map((_, index) => index + 1)
    expect((await send(runner.apiKey, key, chatId, batch(0, seqs.slice(0, 20)))).status).toBe(200)
    expect((await send(runner.apiKey, key, chatId, batch(20, seqs.slice(20)))).status).toBe(200)

    const read = (apiKey: string, query = "") =>
      SELF.fetch(`${BASE}/api/chats/${chatId}/items${query}`, { headers: { "x-api-key": apiKey } })
    const first = await read(runner.apiKey, "?limit=2")
    expect(first.status).toBe(200)
    const page = decodePage(await first.json())
    const older = decodePage(
      await (await read(runner.apiKey, `?before=${String(page.nextBefore)}&limit=64`)).json()
    )
    const cipher = await chatCipher(fromBase64Url(key))
    const stored = await Promise.all(
      [...older.items, ...page.items].map(async (item) =>
        JSON.parse(await cipher.open(chatAddress(chatId, "rendered", item.itemId), item.rendered))
      )
    )

    const reference = emptyMemoryChat()
    const rows = memoryChatRows(reference, chatId)
    await applyChatBatch(
      {
        store: rowsChatStore(rows, runner.deviceId),
        serverId: runner.deviceId,
        sessionId: chatId,
        platform: noPlatformWork
      },
      { stored: rows.receipt, record: rows.setReceipt },
      { journal: "journal-1", after: 0, events: batch(0, seqs).events }
    )
    const expected = [...reference.items.values()]
      .toSorted((left, right) => left.position - right.position)
      .flatMap((item) => {
        const rendered = Effect.runSync(renderChatItem(rows, item.id, undefined))
        return rendered?.renderable === true ? [rendered.item] : []
      })

    expect(page.items).toHaveLength(2)
    expect((await read(runner.apiKey, "?before=soon")).status).toBe(400)
    expect(stored.map((item) => item.sequence)).toEqual(expected.map((item) => item.sequence))
    expect(comparable(stored)).toEqual(comparable(expected))

    const strangerId = `user-${crypto.randomUUID()}`
    const theirs = crypto.randomUUID()
    await testDb()
      .insert(schema.user)
      .values({ id: strangerId, name: "Stranger", email: `${strangerId}@example.test` })
    await testDb()
      .insert(schema.cloudChat)
      .values({ chatId: theirs, userId: strangerId, deviceId: "elsewhere", updatedAt: 0 })
    const foreign = await SELF.fetch(`${BASE}/api/chats/${theirs}/items`, {
      headers: { "x-api-key": runner.apiKey }
    })
    expect(foreign.status).toBe(404)
    expect((await send(runner.apiKey, key, theirs, batch(0, [1]))).status).toBe(403)
  })

  it("sends a prompt to an idle chat, queues the next, and sends it when the turn ends", async () => {
    const runner = await connectMachine(await devLogin(), "sandbox-runner")
    const key = chatKey()
    const chatId = crypto.randomUUID()
    const headers = {
      "x-api-key": runner.apiKey,
      [CHAT_KEY_HEADER]: key,
      "content-type": "application/json"
    }
    const prompt = async (text: string) => {
      const response = await SELF.fetch(`${BASE}/api/chats/${chatId}/prompts`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text })
      })
      return { status: response.status, body: decodeAccepted(await response.json()) }
    }
    expect(
      (await send(runner.apiKey, key, chatId, { journal: "j", after: 0, events: [] })).status
    ).toBe(200)

    const first = await prompt("First prompt")
    const second = await prompt("Second prompt")
    expect([first.status, first.body.delivered, second.body.delivered]).toEqual([
      202,
      "sent",
      "queued"
    ])

    const ended = await send(runner.apiKey, key, chatId, {
      journal: "j",
      after: 0,
      events: [
        turn(1, { turnId: "t1", turnState: "started" }),
        turn(2, { turnId: "t1", turnState: "ended", stopReason: "end_turn" })
      ]
    })
    expect(ended.status).toBe(200)
    expect((await prompt("Third prompt")).body.delivered).toBe("queued")

    const page = decodePage(
      await (
        await SELF.fetch(`${BASE}/api/chats/${chatId}/items`, {
          headers: { "x-api-key": runner.apiKey }
        })
      ).json()
    )
    const cipher = await chatCipher(fromBase64Url(key))
    const items = await Promise.all(
      page.items.map(async (item) =>
        JSON.parse(await cipher.open(chatAddress(chatId, "rendered", item.itemId), item.rendered))
      )
    )
    expect(
      items.map((item) => [item.role, item.role === "user" ? item.text : item.isGenerating])
    ).toEqual([
      ["user", "First prompt"],
      ["assistant", false],
      ["user", "Second prompt"],
      ["assistant", true]
    ])
    expect(
      (
        await SELF.fetch(`${BASE}/api/chats/${crypto.randomUUID()}/prompts`, {
          method: "POST",
          headers,
          body: JSON.stringify({ text: "nowhere" })
        })
      ).status
    ).toBe(404)
  })

  it("pages long text and tool output back sealed, matching what was sent", async () => {
    const runner = await connectMachine(await devLogin(), "sandbox-runner")
    const key = chatKey()
    const chatId = crypto.randomUUID()
    const longText = "line of output\n".repeat(1500)
    const rawOutput = { text: "x".repeat(40_000) }
    const events = [
      { seq: 1, kind: "session.updated", payload: { turnId: "t", turnState: "started" } },
      {
        seq: 2,
        kind: "session.output",
        payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: longText } }
      },
      {
        seq: 3,
        kind: "session.output",
        payload: {
          sessionUpdate: "tool_call",
          toolCallId: "tool-1",
          status: "completed",
          rawOutput
        }
      },
      {
        seq: 4,
        kind: "session.output",
        payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: longText } }
      }
    ]
    expect(
      (await send(runner.apiKey, key, chatId, { journal: "j", after: 0, events })).status
    ).toBe(200)
    const cipher = await chatCipher(fromBase64Url(key))
    const headers = { "x-api-key": runner.apiKey }
    const page = decodePage(
      await (await SELF.fetch(`${BASE}/api/chats/${chatId}/items?limit=64`, { headers })).json()
    )
    const rendered = await Promise.all(
      page.items.map(async (item) =>
        decodeRendered(
          JSON.parse(await cipher.open(chatAddress(chatId, "rendered", item.itemId), item.rendered))
        )
      )
    )
    const reply = rendered.find((item) => item.textResource !== undefined)!
    const readAll = async (path: string, address: (position: number) => string) => {
      const parts: Array<string> = []
      let position: number | undefined = 0
      while (position !== undefined) {
        const response = await SELF.fetch(
          `${BASE}/api/chats/${chatId}/items/${path}?position=${position}`,
          { headers }
        )
        const body = decodeBody(await response.json())
        parts.push(await cipher.open(address(body.position), body.sealed))
        position = body.nextPosition
      }
      return parts.join("")
    }
    const { itemId, entryKey } = reply.textResource!
    const text = await readAll(
      `${itemId}/bodies/${encodeURIComponent(entryKey)}/text`,
      (position) => chatAddress(chatId, "chunk", itemId, entryKey, position)
    )
    expect(text).toBe(longText)
    const tool = await readAll(
      `${itemId}/bodies/${encodeURIComponent("tool:tool-1")}/rawOutput`,
      (position) => chatAddress(chatId, "body", itemId, "tool:tool-1", "rawOutput", position)
    )
    expect(JSON.parse(tool)).toEqual(rawOutput)
    const missing = await SELF.fetch(
      `${BASE}/api/chats/${chatId}/items/${itemId}/bodies/nope/text`,
      { headers }
    )
    expect(missing.status).toBe(404)
    const bad = await SELF.fetch(
      `${BASE}/api/chats/${chatId}/items/${itemId}/bodies/nope/text?position=-1`,
      { headers }
    )
    expect(bad.status).toBe(400)
  })

  it("counts a finished turn as unread until a device marks it read", async () => {
    const runner = await connectMachine(await devLogin(), "sandbox-runner")
    const key = chatKey()
    const chatId = crypto.randomUUID()
    const headers = { "x-api-key": runner.apiKey }
    const events = [
      { seq: 1, kind: "session.updated", payload: { turnId: "t", turnState: "started" } },
      {
        seq: 2,
        kind: "session.updated",
        payload: { turnId: "t", turnState: "ended", stopReason: "end_turn" }
      }
    ]
    expect(
      (await send(runner.apiKey, key, chatId, { journal: "j", after: 0, events })).status
    ).toBe(200)
    const attention = async () =>
      decodeAttentionBody(
        await (await SELF.fetch(`${BASE}/api/chats/${chatId}/items`, { headers })).json()
      ).attention
    const unread = await attention()
    expect(unread).toMatchObject({ unread: 1, working: false, errored: false })

    const read = (revision: unknown) =>
      SELF.fetch(`${BASE}/api/chats/${chatId}/read`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ revision })
      })
    expect((await read(unread.revision)).status).toBe(200)
    expect((await read(0)).status).toBe(200)
    expect(await attention()).toMatchObject({ unread: 0, lastSeenRevision: unread.revision })
    expect((await read("soon")).status).toBe(400)
  })
})
