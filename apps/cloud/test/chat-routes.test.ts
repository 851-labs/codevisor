import { conformanceScript } from "@codevisor/chat-store"
import { toBase64Url } from "@codevisor/cloud-crypto"
import { SELF } from "cloudflare:test"
import { describe, expect, it } from "vitest"

import { CHAT_KEY_HEADER } from "../src/chats/chat-routes.js"
import { BASE, connectMachine, devLogin } from "./cloud-test-support.js"

const chatKey = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)))

const batch = (after: number, seqs: ReadonlyArray<number>) => ({
  journal: "journal-1",
  after,
  events: seqs.map((seq, index) => ({
    seq,
    ...conformanceScript[index]!,
    createdAt: "2026-01-01T00:00:00.000Z"
  }))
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
})
