import { CHAT_KEY_HEADER } from "@codevisor/api"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { describe, expect, it } from "vitest"

import { chatRecoveryClient } from "./chat-recovery.js"
import { chatUploadClient, UploadRefused } from "./chat-upload-client.js"
import { discoverEndpoints } from "./standalone-config.js"

const answering = (status: number, body: unknown) => {
  const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({ url: input instanceof Request ? input.url : input.toString(), init })
    return new Response(JSON.stringify(body), { status })
  }
  return { requests, fetchImpl }
}

it("accepts recovery data only for the requested chat and prompt", async () => {
  const cipher = await chatCipher(new Uint8Array(32).fill(1))
  const recovery = {
    start: { type: "start", commandId: "assignment", harnessId: "codex", cwd: "/work" },
    recap: "previous turn"
  }
  const sealed = await cipher.seal(chatAddress("a", "recovery", "p"), JSON.stringify(recovery))
  const { requests, fetchImpl } = answering(200, { sealed })
  const options = {
    api: () => "https://api.example",
    apiKey: "machine",
    keyFor: () => toBase64Url(new Uint8Array(32).fill(1)),
    fetch: fetchImpl
  }
  const recover = chatRecoveryClient(options)
  await expect(recover("a", "p")).resolves.toEqual(recovery)
  expect(requests[0]?.url).toBe("https://api.example/api/machine/chats/a/recovery/p")
  expect(requests[0]?.init?.headers).toMatchObject({
    "x-api-key": "machine",
    [CHAT_KEY_HEADER]: options.keyFor()
  })
  await expect(recover("b", "p")).rejects.toThrow()
  await expect(recover("a", "old")).rejects.toThrow()
  const stale = chatRecoveryClient({ ...options, fetch: answering(409, {}).fetchImpl })
  await expect(stale("a", "p")).resolves.toBeUndefined()
})

const batch = { journal: "j", after: 0, events: [{ seq: 1, kind: "session.output", payload: {} }] }

describe("chat upload client", () => {
  it("posts a chat's batch with the machine's and the chat's keys", async () => {
    const { requests, fetchImpl } = answering(200, { through: 1 })
    const post = chatUploadClient({
      api: () => "https://api.example",
      apiKey: "machine-key",
      keyFor: () => "chat-key",
      fetch: fetchImpl
    })

    await expect(post("chat/1", batch)).resolves.toEqual({ kind: "committed", through: 1 })
    expect(requests[0]?.url).toBe("https://api.example/api/machine/chats/chat%2F1/events")
    expect(requests[0]?.init?.headers).toMatchObject({
      "x-api-key": "machine-key",
      [CHAT_KEY_HEADER]: "chat-key"
    })
  })

  it("reads a resend request, and refuses anything else", async () => {
    const options = { api: () => "https://api.example", apiKey: "k", keyFor: () => "c" }
    const resend = chatUploadClient({
      ...options,
      fetch: answering(409, { resendAfter: 4 }).fetchImpl
    })
    await expect(resend("chat", batch)).resolves.toEqual({ kind: "resend", after: 4 })

    const refused = chatUploadClient({
      ...options,
      fetch: answering(403, { error: "another machine runs this chat" }).fetchImpl
    })
    await expect(refused("chat", batch)).rejects.toEqual(
      new UploadRefused(403, "another machine runs this chat")
    )
    const broken = chatUploadClient({ ...options, fetch: answering(502, "bad gateway").fetchImpl })
    await expect(broken("chat", batch)).rejects.toThrow("The cloud answered 502")
  })
})

describe("cloud endpoints", () => {
  it("uses the advertised api and realtime origins, or the server itself", async () => {
    const advertised = answering(200, {
      endpoints: { api: "https://api.example/x", realtime: "https://realtime.example" }
    })
    await expect(
      discoverEndpoints("https://cloud.example/", advertised.fetchImpl)
    ).resolves.toEqual({
      api: "https://api.example",
      realtime: "https://realtime.example"
    })
    expect(advertised.requests[0]?.url).toBe("https://cloud.example/.well-known/codevisor")

    const plain = { api: "https://cloud.example", realtime: "https://cloud.example" }
    await expect(
      discoverEndpoints("https://cloud.example", answering(404, {}).fetchImpl)
    ).resolves.toEqual(plain)
    await expect(
      discoverEndpoints(
        "https://cloud.example",
        answering(200, { endpoints: { api: "ftp://x" } }).fetchImpl
      )
    ).resolves.toEqual(plain)
    await expect(
      discoverEndpoints("https://cloud.example", async () => {
        throw new Error("offline")
      })
    ).resolves.toEqual(plain)
  })
})
