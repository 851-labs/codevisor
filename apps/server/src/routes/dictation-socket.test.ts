import { describe, expect, it } from "vitest"
import { WebSocket } from "ws"

import { rawDataBytes } from "../infra/ws-raw-data.js"
import { defaultServerConfig, startCodevisorServer } from "../server.js"
import { jsonRequest, makeServices, run, runningServers } from "../test-support.js"
import { makeVoiceService, MISSING_DICTATION_KEY } from "../voice/voice-service.js"
import { makeFakeLiveApi } from "../voice/voice-test-support.js"
import { DICTATION_IS_OFF, DICTATION_SOCKET_PATH } from "./dictation-socket.js"

const setUp = async ({ flag = true, key = true } = {}) => {
  const live = makeFakeLiveApi()
  const { services } = await makeServices("server-a")
  const auth = { allowLocalhostWithoutAuth: true, requireBearerToken: false }
  const server = await run(
    startCodevisorServer(
      { ...services, voice: makeVoiceService(live) },
      defaultServerConfig({ bootId: "test-boot", auth, id: "server-a", port: 0 })
    )
  )
  runningServers.push(server)
  const put = (path: string, body: unknown) =>
    jsonRequest(server, path, { method: "PUT", body: JSON.stringify(body) })
  if (flag) await put("/v1/feature-flags/dictation", { enabled: true })
  if (key) await put("/v1/voice/settings", { apiKey: "sample" })
  return { live, server }
}

const dictate = ({ server }: Awaited<ReturnType<typeof setUp>>) => {
  const socket = new WebSocket(`${server.url.replace("http", "ws")}${DICTATION_SOCKET_PATH}`)
  const replies: Array<unknown> = []
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()))
  const opened = new Promise<void>((resolve) => socket.once("open", () => resolve()))
  socket.on("message", (data) => replies.push(JSON.parse(rawDataBytes(data).toString("utf8"))))
  return { closed, opened, replies, socket }
}

describe("the dictation socket", () => {
  it("passes sound on and brings the words back", async () => {
    const running = await setUp()
    const { closed, opened, replies, socket } = dictate(running)
    await opened
    socket.send(Buffer.from(new Int16Array(2_400).fill(6_000).buffer))
    const connection = await running.live.inUse(0)
    connection.emit({ type: "session.updated" })
    await connection.whenSent("input_audio_buffer.append")
    socket.send(JSON.stringify({ type: "finish" }))
    await connection.whenSent("input_audio_buffer.commit")
    connection.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "a",
      transcript: "Hello"
    })
    await closed

    expect(replies).toEqual([{ type: "words", settled: "Hello", unsure: "" }, { type: "done" }])
  })

  it("hangs up on OpenAI when the app goes away", async () => {
    const running = await setUp()
    const { opened, socket } = dictate(running)
    await opened
    const connection = await running.live.inUse(0)
    const hungUp = new Promise<void>((resolve) => connection.onClose(resolve))
    socket.close()
    await hungUp
    expect(connection.isClosed()).toBe(true)
  })

  it.each([
    ["the key is missing", { key: false }, { reason: "no-key", message: MISSING_DICTATION_KEY }],
    [
      "it is switched off",
      { flag: false, key: false },
      { reason: "refused", message: DICTATION_IS_OFF }
    ]
  ])("says so when %s", async (_name, options, reason) => {
    const { closed, replies } = dictate(await setUp(options))
    await closed
    expect(replies).toEqual([{ type: "failed", ...reason }])
  })
})
